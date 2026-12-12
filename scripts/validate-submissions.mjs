import { execFileSync } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import {
  MAX_SUBMISSION_BYTES,
  ROOT,
  isMaintainerAssociation,
  listSubmissionFiles,
  loadAssignments,
  loadSubmissions,
  relativePath,
} from "./course-data.mjs";
import { getPublicRepositoryError } from "./repository-validation.mjs";

function fail(message) {
  console.error(`\n提交校验失败：\n${message}\n`);
  process.exit(1);
}

function git(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function getChangedFiles(baseSha, headSha) {
  if (!baseSha || !headSha) {
    return [];
  }

  const output = git([
    "diff",
    "--name-status",
    "--find-renames",
    "--diff-filter=AMDRC",
    `${baseSha}...${headSha}`,
  ]);

  return output
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const [status, firstPath, secondPath] = line.split("\t");
      return {
        status,
        path: secondPath || firstPath,
        oldPath: secondPath ? firstPath : undefined,
      };
    });
}

async function githubApi(path, { allowNotFound = false } = {}) {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!token || !repository) {
    return null;
  }

  const response = await fetch(`${process.env.GITHUB_API_URL || "https://api.github.com"}/repos/${repository}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "d2rs-homework-validator",
    },
  });
  if (response.status === 404 && allowNotFound) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`读取 PR 信息失败（HTTP ${response.status}）`);
  }
  return response.json();
}

async function resolveEffectiveAuthor(author, association) {
  if (!author) {
    return { author, association };
  }
  if (author !== "github-actions[bot]") {
    if (!isMaintainerAssociation(association)) {
      if (await isListedMaintainer(author)) {
        return { author, association: "MAINTAINER" };
      }
      const permission = await githubApi(
        `/collaborators/${encodeURIComponent(author)}/permission`,
        { allowNotFound: true },
      );
      if (["admin", "maintain", "write"].includes(permission?.permission)) {
        return { author, association: "MAINTAINER" };
      }
    }
    return { author, association };
  }

  const pullRequestNumber = process.env.PR_NUMBER;
  if (!pullRequestNumber) {
    return { author, association };
  }

  const pullRequest = await githubApi(`/pulls/${pullRequestNumber}`);
  if (!pullRequest?.user?.login?.includes("github-actions")) {
    fail("机器人提交 PR 的来源无法验证。");
  }

  const issueMatch = /<!-- d2rs-submission-issue:(\d+) -->/u.exec(pullRequest.body ?? "");
  const issueNumber = issueMatch?.[1];
  if (!issueNumber) {
    fail("机器人提交 PR 缺少来源 Issue 标记。");
  }
  if (pullRequest.head.ref !== `submission/issue-${issueNumber}`) {
    fail("机器人提交 PR 的分支名与来源 Issue 不匹配。");
  }

  const issue = await githubApi(`/issues/${issueNumber}`);
  if (!issue?.user?.login) {
    fail("无法读取机器人提交 PR 的来源 Issue。");
  }

  return { author: issue.user.login, association: "CONTRIBUTOR" };
}

async function isListedMaintainer(author) {
  if (!process.env.GITHUB_BASE_SHA) {
    return false;
  }
  try {
    const file = await githubApi(
      `/contents/.github/maintainers.json?ref=${encodeURIComponent(process.env.GITHUB_BASE_SHA)}`,
      { allowNotFound: true },
    );
    if (!file?.content) {
      return false;
    }
    const source = Buffer.from(file.content.replace(/\n/gu, ""), "base64").toString("utf8");
    const maintainers = JSON.parse(source);
    return Array.isArray(maintainers.logins)
      && maintainers.logins.some(
        (login) => String(login).toLowerCase() === author.toLowerCase(),
      );
  } catch {
    return false;
  }
}

function validatePullRequestScope({ changedFiles, author, association }) {
  if (!author || !changedFiles.length || isMaintainerAssociation(association)) {
    return;
  }

  const expectedDirectory = `submissions/${author.toLowerCase()}/`;
  const invalidFiles = changedFiles.filter((file) =>
    [file.path, file.oldPath]
      .filter(Boolean)
      .some((changedPath) => !changedPath.toLowerCase().startsWith(expectedDirectory)),
  );

  if (invalidFiles.length) {
    fail(
      [
        `PR 作者 @${author} 的提交只能修改自己的目录：`,
        `  ${expectedDirectory}<assignment-id>.md`,
        "",
        "不允许修改的文件：",
        ...invalidFiles.map((file) => `  - ${file.path}`),
        "",
        "如果这份 PR 需要修改作业说明或网站，请联系课程维护者。",
      ].join("\n"),
    );
  }

  if (changedFiles.length !== 1) {
    fail(
      [
        `每份 PR 请只提交 1 个作业文件，本次检测到 ${changedFiles.length} 个变更文件：`,
        ...changedFiles.map((file) => `  - ${file.path}`),
      ].join("\n"),
    );
  }

  const file = changedFiles[0];
  if (file.status === "D" || file.status.startsWith("R")) {
    fail("学生提交 PR 不能删除或移动作业文件；如需撤回，请联系课程维护者。");
  }
  if (!file.path.toLowerCase().endsWith(".md")) {
    fail(`提交文件必须是 Markdown（.md）：${file.path}`);
  }
}

try {
  const assignments = await loadAssignments();
  const submissions = await loadSubmissions(assignments);
  const submissionFiles = await listSubmissionFiles();

  if (process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_TOKEN) {
    for (const submission of submissions) {
      if (!submission.repositoryUrl) {
        continue;
      }
      const repositoryError = await getPublicRepositoryError(submission.repositoryUrl, {
        token: process.env.GITHUB_TOKEN,
      });
      if (repositoryError) {
        fail(`${submission.path}：${repositoryError}`);
      }
    }
  }

  for (const file of submissionFiles) {
    const stats = await lstat(file);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      fail(`${relativePath(file)} 必须是普通 Markdown 文件，不能是符号链接。`);
    }
    if (stats.size > MAX_SUBMISSION_BYTES) {
      fail(`${relativePath(file)} 超过 ${MAX_SUBMISSION_BYTES / 1024} KB。`);
    }
  }

  const resolvedAuthor = await resolveEffectiveAuthor(
    process.env.PR_AUTHOR?.trim(),
    process.env.PR_AUTHOR_ASSOCIATION,
  );
  const author = resolvedAuthor.author;
  const association = resolvedAuthor.association;
  const changedFiles = getChangedFiles(
    process.env.GITHUB_BASE_SHA,
    process.env.GITHUB_HEAD_SHA,
  );

  validatePullRequestScope({ changedFiles, author, association });

  if (author && !isMaintainerAssociation(association)) {
    const authorSubmission = submissions.find(
      (submission) => submission.github.toLowerCase() === author.toLowerCase(),
    );
    if (!authorSubmission) {
      fail(
        `PR 中没有找到 github 为 @${author} 的提交。请确认 front matter 与目录名都使用你的 GitHub 用户名。`,
      );
    }
  }

  console.log(
    `校验通过：${assignments.length} 个作业，${submissions.length} 份提交，文件结构与元数据均有效。`,
  );
} catch (error) {
  fail(error.message);
}
