const plugin = require("@opencode/plugin")

module.exports = plugin.defineApp(ctx => {
  const open = ctx.GetService("Store").Memory("menu", 0)
  ctx.AddMenubarItem({
    id: "import", menu: "file", label: "Import Conversation…",
    run: () => open.Set(open.Get() + 1),
  })
})
