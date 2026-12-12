import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ROOT,
  countSubmissionCharacters,
  isValidStudentId,
  loadAssignments,
  loadSubmissions,
  validateLearningNotesProject,
} from "./course-data.mjs";
import { normalizeIssueFormValue, parseIssueForm } from "./issue-forms.mjs";
import { getPublicRepositoryError } from "./repository-validation.mjs";

const token = process.env.SUBMISSION_BOT_TOKEN || process.env.GITHUB_TOKEN;
const usesExternalBotToken = Boolean(process.env.SUBMISSION_BOT_TOKEN);
const repository = process.env.GITHUB_REPOSITORY;
const eventPath = process.env.GITHUB_EVENT_PATH;
const apiBase = `https://api.github.com/repos/${repository}`;
const githubUsernamePattern = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;
const resultMarker = "<!-- d2rs-issue-result -->";
const registrationLabels = [
  "GitHub 用户名",
  "姓名或公开昵称",
  "学号（唯一用户 ID）",
  "课程背景或学习目标（可选）",
  "登记确认",
];

if (!token || !repository || !eventPath) {
  throw new Error("缺少 GITHUB_TOKEN、GITHUB_REPOSITORY 或 GITHUB_EVENT_PATH");
}

const event = JSON.parse(await readFile(eventPath, "utf8"));
const issue = event.issue;

if (!issue) {
  throw new Error("当前事件不包含 Issue 数据");
}

async function github(path, { method = "GET", body } = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "d2rs-homework-bot",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const error = new Error(
      `GitHub API ${method} ${path} 失败：${response.status} ${await response.text()}`,
    );
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

async function upsertIssueComment(content) {
  const markerBody = `${resultMarker}\n${content}`;
  const comments = await github(`/issues/${issue.number}/comments?per_page=100`);
  const existing = comments.find((comment) => comment.body?.includes(resultMarker));

  if (existing) {
    await github(`/issues/comments/${existing.id}`, {
      method: "PATCH",
      body: { body: markerBody },
    });
  } else {
    await github(`/issues/${issue.number}/comments`, {
      method: "POST",
      body: { body: markerBody },
    });
  }
}

function getField(fields, label) {
  return normalizeIssueFormValue(fields[label] ?? "").trim();
}

function validateIdentity(fields) {
  const githubLogin = getField(fields, "GitHub 用户名");
  const errors = [];

  if (!githubUsernamePattern.test(githubLogin)) {
    errors.push("GitHub 用户名格式不正确。");
  }
  if (githubLogin.toLowerCase() !== issue.user.login.toLowerCase()) {
    errors.push(`表单中的用户名必须与当前 GitHub 账户 @${issue.user.login} 一致。`);
  }
  return { github: githubLogin, errors };
}

function getStudentId(fields, errors) {
  const studentId = getField(fields, "学号（唯一用户 ID）");
  if (!isValidStudentId(studentId)) {
    errors.push("学号必须是 2026 开头的 13 位数字。");
  }
  return studentId;
}

async function validateUniqueRegistration(studentId) {
  if (!isValidStudentId(studentId)) {
    return;
  }
  const registrations = await github("/issues?state=all&labels=registration&per_page=100");

  for (const registration of registrations) {
    if (registration.number === issue.number) {
      continue;
    }
    const fields = parseIssueForm(registration.body ?? "", registrationLabels);
    const otherStudentId = getField(fields, "学号（唯一用户 ID）");
    const otherGithub = registration.user.login.toLowerCase();
    const currentGithub = issue.user.login.toLowerCase();

    if (otherStudentId === studentId && otherGithub !== currentGithub) {
      throw new Error(`学号 ${studentId} 已由 GitHub 账号 @${registration.user.login} 登记。`);
    }
    if (otherGithub === currentGithub && otherStudentId && otherStudentId !== studentId) {
      throw new Error(
        `GitHub 账号 @${registration.user.login} 已登记学号 ${otherStudentId}，不能使用另一个学号。`,
      );
    }
  }
}

async function getRegisteredIdentity(githubLogin) {
  const registrations = await github("/issues?state=all&labels=registration&per_page=100");
  const registration = registrations.find(
    (item) => item.user.login.toLowerCase() === githubLogin.toLowerCase(),
  );

  if (registration) {
    const fields = parseIssueForm(registration.body ?? "", registrationLabels);
    const studentId = getField(fields, "学号（唯一用户 ID）");
    const studentName = getField(fields, "姓名或公开昵称");
    if (isValidStudentId(studentId) && studentName.length >= 2) {
      return { registration, studentId, studentName };
    }
    throw new Error(
      `成员登记 Issue #${registration.number} 中的学号或姓名无效，请先更正登记信息。`,
    );
  }

  const assignments = await loadAssignments();
  const submissions = await loadSubmissions(assignments);
  const previous = submissions.find(
    (submission) => submission.github.toLowerCase() === githubLogin.toLowerCase(),
  );
  if (previous) {
    return {
      registration: null,
      studentId: previous.studentId,
      studentName: previous.studentName,
    };
  }

  throw new Error(
    "没有找到你的课程成员信息。请先提交“课程成员登记”Issue，再重新编辑本次学习笔记 Issue。",
  );
}

async function processRegistration(fields) {
  const { github: githubLogin, errors } = validateIdentity(fields);
  const studentId = getStudentId(fields, errors);
  const studentName = getField(fields, "姓名或公开昵称");
  const confirmation = getField(fields, "登记确认");

  if (studentName.length < 2) {
    errors.push("姓名或公开昵称至少需要 2 个字符。");
  }
  if (!confirmation.includes("[x]")) {
    errors.push("请勾选登记确认。");
  }
  if (errors.length) {
    await upsertIssueComment(
      `### 登记信息还需要修改\n\n${errors.map((error) => `- ${error}`).join("\n")}\n\n请直接编辑本 Issue，保存后系统会重新检查。`,
    );
    throw new Error("成员登记信息无效");
  }

  try {
    await validateUniqueRegistration(studentId);
  } catch (error) {
    await upsertIssueComment(
      `### 学号不能登记\n\n${error.message}\n\n每个学号只能绑定一个 GitHub 账号。请编辑本 Issue 后重新检查。`,
    );
    throw error;
  }

  await github(`/issues/${issue.number}/labels`, {
    method: "POST",
    body: { labels: ["registration-complete"] },
  });
  await upsertIssueComment(
    `### 登记已确认\n\n- GitHub：@${githubLogin}\n- 学号：${studentId}\n- 公开姓名：${studentName}\n\n教师可以在带 \`registration-complete\` 标签的 Issue 中统一查看课程成员。`,
  );
}

async function getBranchSha(branch, fallbackSha) {
  const reference = await github(`/git/ref/heads/${encodeURIComponent(branch)}`);
  if (reference) {
    return reference.object.sha;
  }
  await github("/git/refs", {
    method: "POST",
    body: { ref: `refs/heads/${branch}`, sha: fallbackSha },
  });
  return fallbackSha;
}

async function validateGeneratedFile(filePath, markdown) {
  const absolutePath = path.join(ROOT, filePath);
  const directory = path.dirname(absolutePath);
  let previousContent;

  await mkdir(directory, { recursive: true });
  try {
    previousContent = await readFile(absolutePath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  await writeFile(absolutePath, markdown, "utf8");
  try {
    execFileSync(process.execPath, ["scripts/validate-submissions.mjs"], {
      cwd: ROOT,
      stdio: "inherit",
    });
  } finally {
    if (previousContent) {
      await writeFile(absolutePath, previousContent);
    } else {
      await rm(absolutePath, { force: true });
      try {
        await rmdir(directory);
      } catch {
        // The directory can be non-empty in the Actions checkout.
      }
    }
  }
}

async function publishSubmission({
  assignment,
  assignmentId,
  githubLogin,
  studentId,
  studentName,
  markdown,
  details = [],
}) {
  const filePath = `submissions/${githubLogin}/${assignmentId}.md`;
  const branch = `submission/issue-${issue.number}`;

  try {
    await validateGeneratedFile(filePath, markdown);
  } catch {
    await upsertIssueComment(
      "### 自动格式校验未通过\n\n生成的文件没有通过仓库校验。请检查用户名、成员身份、链接或作业内容后重新编辑 Issue。",
    );
    throw new Error("生成的作业文件未通过校验");
  }

  const repositoryInfo = await github("");
  const defaultBranch = repositoryInfo.default_branch;
  const baseReference = await github(`/git/ref/heads/${encodeURIComponent(defaultBranch)}`);
  await getBranchSha(branch, baseReference.object.sha);
  const encodedFilePath = filePath.split("/").map(encodeURIComponent).join("/");
  const existing = await github(`/contents/${encodedFilePath}?ref=${encodeURIComponent(branch)}`);
  const previousContent = existing
    ? Buffer.from(existing.content.replace(/\n/gu, ""), "base64").toString("utf8")
    : "";
  let updated = false;

  let headSha = (
    await github(`/git/ref/heads/${encodeURIComponent(branch)}`)
  ).object.sha;
  if (previousContent !== markdown) {
    const commitResult = await github(`/contents/${encodedFilePath}`, {
      method: "PUT",
      body: {
        message: `Submit ${assignmentId} from issue #${issue.number}`,
        content: Buffer.from(markdown, "utf8").toString("base64"),
        branch,
        ...(existing ? { sha: existing.sha } : {}),
      },
    });
    headSha = commitResult.commit.sha;
    updated = true;
  }

  const owner = repository.split("/")[0];
  const existingPulls = await github(
    `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  );
  const prBody = [
    `<!-- d2rs-submission-issue:${issue.number} -->`,
    `本 PR 由 Issue #${issue.number} 自动生成。学生直接编辑 Issue 即可更新提交。`,
    "",
    `- 作业：${assignment.title}`,
    `- 学号：${studentId}`,
    `- 学生：${studentName} (@${githubLogin})`,
    ...details.map((detail) => `- ${detail}`),
    `- 文件：\`${filePath}\``,
    "",
    "合并前请等待自动校验、AI 学习反馈和教师审核。",
  ].join("\n");
  const prTitle = `作业提交：${studentName} / ${assignment.title}`;
  let pullRequest = existingPulls?.[0];

  if (pullRequest) {
    pullRequest = await github(`/pulls/${pullRequest.number}`, {
      method: "PATCH",
      body: { title: prTitle, body: prBody },
    });
  } else {
    try {
      pullRequest = await github("/pulls", {
        method: "POST",
        body: {
          title: prTitle,
          head: branch,
          base: defaultBranch,
          body: prBody,
        },
      });
    } catch (error) {
      if (error.status === 403 && error.message.includes("not permitted to create")) {
        const compareUrl = `https://github.com/${repository}/compare/${defaultBranch}...${encodeURIComponent(branch)}?expand=1`;
        await upsertIssueComment(
          [
            "### 作业文件已生成并校验通过",
            "",
            `分支 \`${branch}\` 已准备好，但当前组织策略禁止 GitHub Actions 自动创建 PR。`,
            "",
            `课程维护者可以点击 [一键创建 PR](${compareUrl})。`,
            "",
            "如需让学生完全零操作，组织管理员可开启 “Allow GitHub Actions to create and approve pull requests”，或为仓库配置 `SUBMISSION_BOT_TOKEN`。",
          ].join("\n"),
        );
        return;
      }
      throw error;
    }
  }

  if (!usesExternalBotToken) {
    await github("/check-runs", {
      method: "POST",
      body: {
        name: "validate",
        head_sha: headSha,
        status: "completed",
        conclusion: "success",
        external_id: `issue-${issue.number}`,
        output: {
          title: "Issue 提交校验通过",
          summary: "机器人已对照作业目录、身份、文件路径、front matter 和公开链接完成校验。",
        },
      },
    });

    await github("/actions/workflows/ai-feedback.yml/dispatches", {
      method: "POST",
      body: {
        ref: defaultBranch,
        inputs: { pr_number: String(pullRequest.number) },
      },
    });
  }

  await upsertIssueComment(
    [
      `### ${updated ? "提交已生成并更新" : "提交已经是最新版本"}`,
      "",
      `Pull Request：[#${pullRequest.number}](${pullRequest.html_url})`,
      "",
      "格式检查和公开链接校验已通过；配置 AI 反馈后还会收到学习建议。教师审核合并后，作品会发布到网站。",
      "",
      "如需修改内容，直接编辑本 Issue 即可，不需要关闭或重新创建。",
    ].join("\n"),
  );
}

async function processHomework(fields) {
  const { github: githubLogin, errors } = validateIdentity(fields);
  const studentId = getStudentId(fields, errors);
  const studentName = getField(fields, "姓名或公开昵称");
  const title = getField(fields, "本次提交标题");
  const assignmentId = getField(fields, "选择作业");
  const essay = getField(fields, "作业正文");
  const confirmation = getField(fields, "提交前确认");
  const assignments = await loadAssignments();
  const assignment = assignments.find((item) => item.id === assignmentId && item.status !== "draft");

  if (studentName.length < 2) {
    errors.push("姓名或公开昵称至少需要 2 个字符。");
  }
  if (title.length < 2) {
    errors.push("提交标题至少需要 2 个字符。");
  }
  if (!assignment) {
    errors.push("请选择一个当前已发布的作业。");
  } else if (assignment.submissionKind === "repository") {
    errors.push("该作业需要填写“人工智能应用学习笔记”专用 Issue 表单。");
  }
  if (essay.length < 20) {
    errors.push("作业正文至少需要 20 个字符。");
  }
  const characterCount = countSubmissionCharacters(essay);
  if (assignment?.maxCharacters && characterCount > assignment.maxCharacters) {
    errors.push(
      `作业正文不能超过 ${assignment.maxCharacters} 字（当前 ${characterCount} 字）。`,
    );
  }
  if (!confirmation.includes("[x]")) {
    errors.push("请完成提交前确认。");
  }

  if (errors.length) {
    await upsertIssueComment(
      `### 作业还不能生成 PR\n\n${errors.map((error) => `- ${error}`).join("\n")}\n\n请直接编辑本 Issue，保存后系统会重新检查。`,
    );
    throw new Error("作业表单信息无效");
  }

  const markdown = [
    "---",
    `assignment: ${assignmentId}`,
    `github: ${githubLogin}`,
    `studentId: ${JSON.stringify(studentId)}`,
    `studentName: ${JSON.stringify(studentName)}`,
    `title: ${JSON.stringify(title)}`,
    `submittedAt: ${JSON.stringify(new Date(issue.updated_at).toISOString())}`,
    "---",
    "",
    essay,
    "",
  ].join("\n");

  await publishSubmission({
    assignment,
    assignmentId,
    githubLogin,
    studentId,
    studentName,
    markdown,
  });
}

async function processLearningNotes(fields) {
  const { github: githubLogin, errors } = validateIdentity(fields);
  const repositoryName = getField(fields, "仓库名称");
  const repositoryUrl = getField(fields, "仓库链接");
  const pagesUrl = getField(fields, "公开访问链接");
  const featureDescription = getField(fields, "特色说明");
  const confirmation = getField(fields, "提交前确认");
  const assignments = await loadAssignments();
  const assignment = assignments.find(
    (item) => item.id === "week-02-analysis" && item.submissionKind === "repository",
  );

  errors.push(
    ...validateLearningNotesProject({
      github: githubLogin,
      repositoryName,
      repositoryUrl,
      pagesUrl,
    }),
  );
  const featureCharacters = countSubmissionCharacters(featureDescription);
  if (featureCharacters < 20) {
    errors.push("特色说明至少需要 20 个有效字符。");
  }
  if (featureCharacters > 2000) {
    errors.push(`特色说明不能超过 2000 字（当前 ${featureCharacters} 字）。`);
  }
  if (!confirmation.includes("[x]")) {
    errors.push("请完成提交前确认。");
  }
  if (!assignment) {
    errors.push("第二次作业尚未正确配置。");
  }
  if (!errors.length) {
    const repositoryError = await getPublicRepositoryError(repositoryUrl, { token });
    if (repositoryError) {
      errors.push(repositoryError);
    }
  }

  if (errors.length) {
    await upsertIssueComment(
      `### 项目信息还不能生成提交记录\n\n${errors.map((error) => `- ${error}`).join("\n")}\n\n请直接编辑本 Issue，保存后系统会重新检查。`,
    );
    throw new Error("学习笔记项目信息无效");
  }

  let identity;
  try {
    identity = await getRegisteredIdentity(githubLogin);
  } catch (error) {
    await upsertIssueComment(`### 缺少课程身份信息\n\n${error.message}`);
    throw error;
  }

  const title = `人工智能应用学习笔记：${repositoryName}`;
  const body = [
    "## 项目仓库",
    "",
    `[${githubLogin}/${repositoryName}](${repositoryUrl})`,
    "",
    "## 公开访问",
    "",
    `[${pagesUrl}](${pagesUrl})`,
    "",
    "## 特色说明",
    "",
    featureDescription,
  ].join("\n");
  const markdown = [
    "---",
    `assignment: ${assignment.id}`,
    `github: ${JSON.stringify(githubLogin)}`,
    `studentId: ${JSON.stringify(identity.studentId)}`,
    `studentName: ${JSON.stringify(identity.studentName)}`,
    `title: ${JSON.stringify(title)}`,
    `submittedAt: ${JSON.stringify(new Date(issue.updated_at).toISOString())}`,
    `repositoryName: ${JSON.stringify(repositoryName)}`,
    `repositoryUrl: ${JSON.stringify(repositoryUrl)}`,
    `pagesUrl: ${JSON.stringify(pagesUrl)}`,
    "---",
    "",
    body,
    "",
  ].join("\n");

  await publishSubmission({
    assignment,
    assignmentId: assignment.id,
    githubLogin,
    studentId: identity.studentId,
    studentName: identity.studentName,
    markdown,
    details: [
      `仓库：${repositoryUrl}`,
      `公开访问：${pagesUrl}`,
    ],
  });
}

async function main() {
  const labels = issue.labels.map((label) => (typeof label === "string" ? label : label.name));

  if (labels.includes("homework-submission")) {
    const fields = parseIssueForm(issue.body ?? "", [
      "选择作业",
      "GitHub 用户名",
      "学号（唯一用户 ID）",
      "姓名或公开昵称",
      "本次提交标题",
      "作业正文",
      "提交前确认",
    ]);
    await processHomework(fields);
    return;
  }
  if (labels.includes("registration")) {
    const fields = parseIssueForm(issue.body ?? "", [
      "GitHub 用户名",
      "姓名或公开昵称",
      "学号（唯一用户 ID）",
      "课程背景或学习目标（可选）",
      "登记确认",
    ]);
    await processRegistration(fields);
    return;
  }
  if (labels.includes("learning-notes-project")) {
    const fields = parseIssueForm(issue.body ?? "", [
      "GitHub 用户名",
      "仓库名称",
      "仓库链接",
      "公开访问链接",
      "特色说明",
      "提交前确认",
    ]);
    await processLearningNotes(fields);
    return;
  }
  console.log("Issue 不包含可处理的课程标签，跳过。");
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
