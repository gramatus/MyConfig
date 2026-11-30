-- Not loaded: install.sh links ~/.config/nvim to .config/nvim.kickstart, the live config.
local null_ls = require("null-ls")

null_ls.setup({
    sources = {
        null_ls.builtins.formatting.prettierd,
        null_ls.builtins.diagnostics.eslint,
    },
})
