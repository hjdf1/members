import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ROOT,
  loadAssignments,
  loadSubmissions,
} from "./course-data.mjs";

const config = JSON.parse(await readFile(path.join(ROOT, "course.config.json"), "utf8"));
const assignments = await loadAssignments();
const submissions = await loadSubmissions(assignments);

const publicAssignments = assignments
  .filter((assignment) => assignment.status !== "draft")
  .map((assignment) => ({
    id: assignment.id,
    title: assignment.title,
    description: assignment.description,
    due: new Date(assignment.due).toISOString(),
    status: assignment.status,
    order: assignment.order,
    maxCharacters: assignment.maxCharacters,
    submissionKind: assignment.submissionKind,
    instructionsMarkdown: assignment.instructionsMarkdown,
    submissionCount: submissions.filter((submission) => submission.assignment === assignment.id).length,
  }));

const visibleAssignmentIds = new Set(publicAssignments.map((assignment) => assignment.id));
const publicSubmissions = submissions.filter((submission) =>
  visibleAssignmentIds.has(submission.assignment),
);

const content = {
  config: {
    ...config,
    repository: process.env.GITHUB_REPOSITORY || config.repository,
  },
  assignments: publicAssignments,
  submissions: publicSubmissions,
  generatedAt: new Date().toISOString(),
};

const outputDirectory = path.join(ROOT, "public");
await mkdir(outputDirectory, { recursive: true });
await writeFile(path.join(outputDirectory, "content.json"), `${JSON.stringify(content, null, 2)}\n`);

console.log(
  `已生成 public/content.json：${publicAssignments.length} 个作业，${publicSubmissions.length} 份提交。`,
);
