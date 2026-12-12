export type AssignmentStatus = "open" | "closed" | "draft";

export interface CourseConfig {
  title: string;
  shortTitle: string;
  subtitle: string;
  description: string;
  semester: string;
  repository: string;
}

export interface Assignment {
  id: string;
  title: string;
  description: string;
  due: string;
  status: AssignmentStatus;
  order: number;
  maxCharacters?: number;
  submissionKind?: "repository";
  instructionsMarkdown: string;
  submissionCount: number;
}

export interface Submission {
  assignment: string;
  github: string;
  studentId: string;
  studentName: string;
  title: string;
  submittedAt: string;
  path: string;
  bodyMarkdown: string;
  repositoryName?: string;
  repositoryUrl?: string;
  pagesUrl?: string;
}

export interface SiteContent {
  config: CourseConfig;
  assignments: Assignment[];
  submissions: Submission[];
  generatedAt: string;
}
