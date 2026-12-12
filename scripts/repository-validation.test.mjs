import assert from "node:assert/strict";
import test from "node:test";
import { getPublicRepositoryError } from "./repository-validation.mjs";

test("公开 GitHub 仓库存在时校验通过", async () => {
  const error = await getPublicRepositoryError(
    "https://github.com/octocat/Hello-World",
    {
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        json: async () => ({ private: false }),
      }),
    },
  );
  assert.equal(error, null);
});

test("不存在的仓库返回明确错误", async () => {
  const error = await getPublicRepositoryError(
    "https://github.com/octocat/missing-repository",
    {
      fetchImpl: async () => ({
        status: 404,
        ok: false,
        json: async () => ({}),
      }),
    },
  );
  assert.match(error, /仓库不存在/);
});

test("私有仓库不能作为公开项目提交", async () => {
  const error = await getPublicRepositoryError(
    "https://github.com/octocat/private-project",
    {
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        json: async () => ({ private: true }),
      }),
    },
  );
  assert.match(error, /必须设置为公开/);
});
