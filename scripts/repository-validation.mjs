import { parseGitHubRepositoryUrl } from "./course-data.mjs";

export async function getPublicRepositoryError(
  repositoryUrl,
  { token, fetchImpl = fetch } = {},
) {
  const coordinates = parseGitHubRepositoryUrl(repositoryUrl);
  if (!coordinates) {
    return "仓库链接格式不正确。";
  }

  try {
    const response = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(coordinates.github)}/${
        encodeURIComponent(coordinates.repositoryName)
      }`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "d2rs-homework-validator",
        },
      },
    );
    if (response.status === 404) {
      return "仓库不存在或当前账户无权访问；学习笔记项目必须使用公开仓库。";
    }
    if (!response.ok) {
      return `暂时无法核验仓库是否存在（GitHub API HTTP ${response.status}），请稍后重试。`;
    }
    const repositoryInfo = await response.json();
    if (repositoryInfo.private !== false) {
      return "学习笔记项目仓库必须设置为公开。";
    }
    return null;
  } catch {
    return "暂时无法连接 GitHub 核验仓库是否存在，请稍后重试。";
  }
}
