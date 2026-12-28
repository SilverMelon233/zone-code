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
  test("gives GPT-5+ patch and leaves edit and write hidden", () => {
    for (const model of [makeModel("openai", "gpt-5"), makeModel("azure", "dep", { modelID: Model.ID.make("gpt-6") })])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["edit", "write"],
      })
  })

  test("keeps edit and write instead of patch for gpt-4 and gpt-oss models", () => {
    for (const model of [
      makeModel("openai", "gpt-4.1"),
      makeModel("openrouter", "openai/gpt-oss-120b"),
      makeModel("azure", "gpt-dep", { modelID: Model.ID.make("gpt-4o") }),
    ])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["patch"],
      })
  })

  test("keeps edit and write for all other models", () => {
    for (const model of [
      makeModel("anthropic", "custom-sonnet"),
      makeModel("claude-agent", "opus"),
      makeModel("deepseek", "deepseek-reasoner"),
      makeModel("zhipu", "glm-5.3"),
      makeModel("google", "gemini-4-neon"),
    ])
      expect(policy(model)).toEqual({
        direct: [],
        hidden: ["patch"],
      })
  })

  test("hides websearch when unavailable", () => {
    expect(policy(undefined, false)).toEqual({ direct: [], hidden: ["websearch"] })
    expect(policy(undefined, true)).toEqual({ direct: [], hidden: [] })
  })
})
