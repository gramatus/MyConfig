-- Not loaded: install.sh links ~/.config/nvim to .config/nvim.kickstart, the live config.
-- disable netrw at the very start of your init.lua
vim.g.loaded_netrw = 1
vim.g.loaded_netrwPlugin = 1

require("torgst")
-- Create a "fake clipboard", this will allow copying internally in codespaces running in the web using VIM copy mode
vim.cmd [[
  if getenv("CODESPACES")==?"true"
      echo "Setting fake clipboard for Codespaces"
      let g:clipboard = {
    \   'name': 'FileClipboard',
    \   'copy': {
    \      '+': ['tee', '/tmp/clipboard_plus.txt'],
    \      '*': ['tee', '/tmp/clipboard_star.txt'],
    \    },
    \   'paste': {
    \      '+': 'cat /tmp/clipboard_plus.txt',
    \      '*': 'cat /tmp/clipboard_star.txt',
    \   },
    \   'cache_enabled': 0,
    \ }
  else
    echo "NOT CS"
  endif
]]
-- vim.cmd[[
-- xmap gc  <Plug>VSCodeCommentary
-- nmap gc  <Plug>VSCodeCommentary
-- omap gc  <Plug>VSCodeCommentary
-- nmap gcc <Plug>VSCodeCommentaryLine
-- ]]
