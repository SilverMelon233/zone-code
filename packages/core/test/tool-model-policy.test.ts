import { describe, expect, test } from "bun:test"
import { Provider } from "@zonecode/core/provider"
import { Model } from "@zonecode/core/model"
import { modelTools } from "@zonecode/core/tool/model-policy"

const makeModel = (
  providerID: string,
  id: string,
  overrides: Partial<Pick<Model.Info, "modelID" | "family" | "canonical">> = {},
): Model.Info => ({
  ...Model.Info.default(Provider.ID.make(providerID), Model.ID.make(id)),
  ...overrides,
  package: Provider.aisdk("@ai-sdk/openai"),
})

const policy = (model: Model.Info | undefined, websearch = true) => {
  const result = modelTools({ model, websearch })
  return { direct: [...result.direct].sort(), hidden: [...result.hidden].sort() }
}

describe("modelTools", () => {
  test("hides edit and write for every model so file changes use patch", () => {
    for (const model of [
      undefined,
      makeModel("openai", "gpt-5"),
      makeModel("azure", "dep", { modelID: Model.ID.make("gpt-6") }),
      makeModel("openai", "gpt-4.1"),
      makeModel("openrouter", "openai/gpt-oss-120b"),
      makeModel("anthropic", "custom-sonnet"),
      makeModel("claude-agent", "opus"),
      makeModel("deepseek", "deepseek-reasoner"),
      makeModel("zhipu", "glm-5.3"),
      makeModel("google", "gemini-4-neon"),
    ])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["edit", "write"],
      })
  })

  test("hides websearch when unavailable", () => {
    expect(policy(undefined, false)).toEqual({ direct: [], hidden: ["edit", "websearch", "write"] })
    expect(policy(undefined, true)).toEqual({ direct: [], hidden: ["edit", "write"] })
  })
})
