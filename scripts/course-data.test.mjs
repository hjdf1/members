import assert from "node:assert/strict";
import test from "node:test";
import {
  countSubmissionCharacters,
  getGitHubPagesUrlValidationError,
  isGitHubPagesUrlForRepository,
  isValidStudentId,
  parseGitHubRepositoryUrl,
  validateLearningNotesProject,
} from "./course-data.mjs";

test("500 字限制按可见字符统计，不计空白和 Markdown 标记", () => {
  const markdown = `## 关键发现

这是 **重要** 内容。

- 第一项
- 第二项

[来源](https://example.com)`;

  assert.equal(countSubmissionCharacters(markdown), 19);
});

test("学号必须是 2026 开头的 13 位数字", () => {
  assert.equal(isValidStudentId("2026000000000"), true);
  assert.equal(isValidStudentId("202600000000"), false);
  assert.equal(isValidStudentId("20260000000000"), false);
  assert.equal(isValidStudentId("2025000000000"), false);
  assert.equal(isValidStudentId("2026ABCDEFGHI"), false);
});

test("解析公开 GitHub 仓库链接", () => {
  assert.deepEqual(
    parseGitHubRepositoryUrl("https://github.com/Octocat/AI-Notes.git"),
    { github: "Octocat", repositoryName: "AI-Notes" },
  );
  assert.equal(
    parseGitHubRepositoryUrl("http://github.com/octocat/ai-notes"),
    null,
  );
  assert.equal(
    parseGitHubRepositoryUrl("https://github.com/octocat/ai-notes/tree/main"),
    null,
  );
  assert.equal(
    parseGitHubRepositoryUrl("https://example.com/octocat/ai-notes"),
    null,
  );
});

test("GitHub Pages 链接必须包含同一用户名和仓库名", () => {
  assert.equal(
    isGitHubPagesUrlForRepository(
      "https://octocat.github.io/ai-notes/",
      "octocat",
      "ai-notes",
    ),
    true,
  );
  assert.equal(
    isGitHubPagesUrlForRepository(
      "https://someone.github.io/ai-notes/",
      "octocat",
      "ai-notes",
    ),
    false,
  );
  assert.equal(
    isGitHubPagesUrlForRepository(
      "https://octocat.github.io/other-notes/",
      "octocat",
      "ai-notes",
    ),
    false,
  );
  assert.equal(
    isGitHubPagesUrlForRepository(
      "https://notes.example.com/",
      "octocat",
      "ai-notes",
    ),
    false,
  );

  assert.match(
    getGitHubPagesUrlValidationError(
      "https://someone.github.io/ai-notes/",
      "octocat",
      "ai-notes",
    ),
    /GitHub 用户名/,
  );
  assert.match(
    getGitHubPagesUrlValidationError(
      "https://octocat.github.io/other-notes/",
      "octocat",
      "ai-notes",
    ),
    /仓库名称/,
  );
});

test("学习笔记项目同时校验仓库链接和 Pages 链接", () => {
  const valid = {
    github: "octocat",
    repositoryName: "ai-notes",
    repositoryUrl: "https://github.com/octocat/ai-notes",
    pagesUrl: "https://octocat.github.io/ai-notes/",
  };
  assert.deepEqual(validateLearningNotesProject(valid), []);

  const mismatched = {
    ...valid,
    repositoryUrl: "https://github.com/another-user/ai-notes",
    pagesUrl: "https://octocat.github.io/another-project/",
  };
  assert.equal(validateLearningNotesProject(mismatched).length, 2);
});
