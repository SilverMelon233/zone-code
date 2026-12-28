import { Layer } from "effect"
import { Config } from "@zonecode/core/config"
import { Location } from "@zonecode/core/location"
import { AbsolutePath } from "@zonecode/core/schema"
import { location } from "./location"

export const emptyConfigLayer = Config.testLayer()

export const testLocationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ zone: "test", directory: AbsolutePath.make(process.cwd()) })),
)
