import { expect, test } from "bun:test"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.ZONECODE_PASSWORD
  const previousLegacyPassword = process.env.ZONECODE_SERVER_PASSWORD
  const previousValue = process.env.ZONECODE_SESSION_ENV_TEST
  process.env.ZONECODE_PASSWORD = "password"
  process.env.ZONECODE_SERVER_PASSWORD = "legacy"
  process.env.ZONECODE_SESSION_ENV_TEST = "included"

  const environment = Env.session()

  if (previousPassword === undefined) delete process.env.ZONECODE_PASSWORD
  else process.env.ZONECODE_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.ZONECODE_SERVER_PASSWORD
  else process.env.ZONECODE_SERVER_PASSWORD = previousLegacyPassword
  if (previousValue === undefined) delete process.env.ZONECODE_SESSION_ENV_TEST
  else process.env.ZONECODE_SESSION_ENV_TEST = previousValue

  expect(environment.ZONECODE_PASSWORD).toBeUndefined()
  expect(environment.ZONECODE_SERVER_PASSWORD).toBeUndefined()
  expect(environment.ZONECODE_SESSION_ENV_TEST).toBe("included")
})
