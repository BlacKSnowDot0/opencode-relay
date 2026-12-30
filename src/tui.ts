import { Plugin } from "@opencode/plugin/tui"
import { setup } from "./ui"

export default Plugin.define({ id: "opencode-import", setup: context => setup(context) })
