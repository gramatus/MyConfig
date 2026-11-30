-- Not loaded: install.sh links ~/.config/nvim to .config/nvim.kickstart, the live config.
require("nvim-tree").setup({
    sort_by = "case_sensitive",
    view = {
        width = 30,
    },
    renderer = {
        group_empty = true,
    },
    filters = {
        dotfiles = false,
        git_clean = false
    },
})
