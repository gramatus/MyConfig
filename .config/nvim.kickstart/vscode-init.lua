-- Neovim config for VS Code, loaded by init.lua when vscode-neovim starts Neovim.
-- VS Code owns the UI, so this file carries editing behaviour only: no plugins,
-- no display options, no LSP setup. Editor features go through VS Code commands.

if not vim.g.vscode then
  return
end

local vscode = require 'vscode'

local function action(name)
  return function()
    vscode.action(name)
  end
end

local function map(mode, lhs, rhs, desc)
  vim.keymap.set(mode, lhs, rhs, { desc = desc })
end

-- Fixed socket that agents query read-only, per home/.claude/hooks/rules/approve-nvim-queries.ts.
local socket = vim.fn.stdpath 'state' .. '/vscode.sock'
vim.fn.mkdir(vim.fn.fnamemodify(socket, ':h'), 'p')
os.remove(socket)
pcall(vim.fn.serverstart, socket)

vim.g.mapleader = ' '
vim.g.maplocalleader = ' '

-- Yank and paste through the system clipboard. In WSL the extension routes + to VS Code's.
vim.opt.clipboard = 'unnamedplus'

-- Flash the yanked text, as the terminal config does.
vim.api.nvim_create_autocmd('TextYankPost', {
  group = vim.api.nvim_create_augroup('vscode-highlight-yank', { clear = true }),
  callback = function()
    vim.hl.on_yank()
  end,
})

vim.opt.ignorecase = true
vim.opt.smartcase = true
vim.opt.timeoutlen = 1000

-- Search count such as [2/5] as virtual text after the match line, which vscode-neovim draws in the editor.
local search_ns = vim.api.nvim_create_namespace 'vscode-search-count'
local search_count_buf, search_count_pos

local function clear_search_count()
  if search_count_buf and vim.api.nvim_buf_is_valid(search_count_buf) then
    vim.api.nvim_buf_clear_namespace(search_count_buf, search_ns, 0, -1)
  end
  search_count_buf, search_count_pos = nil, nil
end

-- The finding and optional-item markers in PR review docs, searched bare, as `*` gives them, or wrapped in backticks.
local function is_review_marker(pattern)
  local bare = pattern:match '^`(.*)`$' or pattern
  bare = bare:match '^\\<(_+)\\>$' or bare
  return bare == ('_'):rep(10) or bare == ('_'):rep(5)
end

-- Widen a marker search to its backticks, so this jump and every n after it lands on the opening backtick.
local function land_on_marker_backtick()
  local pattern = vim.fn.getreg '/'
  if not is_review_marker(pattern) or pattern:sub(1, 1) == '`' then
    return
  end
  vim.fn.setreg('/', '`' .. pattern .. '`')
  local row, col = unpack(vim.api.nvim_win_get_cursor(0))
  if col > 0 and vim.api.nvim_get_current_line():sub(col, col) == '`' then
    vim.api.nvim_win_set_cursor(0, { row, col - 1 })
  end
end

local function show_search_count()
  clear_search_count()
  local ok, count = pcall(vim.fn.searchcount, { maxcount = 999, timeout = 100 })
  if not ok or count.total == 0 then
    return
  end
  -- An own group, set on each use: the extension clears Comment, and a colorscheme reload clears custom groups.
  vim.api.nvim_set_hl(0, 'VSCodeSearchCount', { fg = '#8a8a8a', italic = true })
  local row = vim.fn.line '.' - 1
  -- The finding and optional-item markers in PR review docs also match once in the legend, so count from 0 there.
  local offset = is_review_marker(vim.fn.getreg '/') and 1 or 0
  local text = ('[%d/%d]'):format(count.current - offset, count.total - offset)
  vim.api.nvim_buf_set_extmark(0, search_ns, row, 0, { virt_text = { { text, 'VSCodeSearchCount' } }, virt_text_pos = 'eol' })
  search_count_buf, search_count_pos = vim.api.nvim_get_current_buf(), vim.api.nvim_win_get_cursor(0)
end

for _, key in ipairs { 'n', 'N', '*', '#' } do
  map('n', key, function()
    pcall(vim.cmd, 'normal! ' .. vim.v.count1 .. key)
    land_on_marker_backtick()
    show_search_count()
  end, 'Search and show match count')
end

vim.api.nvim_create_autocmd('CmdlineLeave', {
  group = vim.api.nvim_create_augroup('vscode-search-count', { clear = true }),
  pattern = { '/', '?' },
  callback = function()
    if not vim.v.event.abort then
      vim.schedule(function()
        land_on_marker_backtick()
        show_search_count()
      end)
    end
  end,
})

-- The jump itself fires CursorMoved, so only a move away from the counted position clears it.
vim.api.nvim_create_autocmd('CursorMoved', {
  group = 'vscode-search-count',
  callback = function()
    local here = { vim.api.nvim_get_current_buf(), vim.api.nvim_win_get_cursor(0) }
    if search_count_buf and not vim.deep_equal({ search_count_buf, search_count_pos }, here) then
      clear_search_count()
    end
  end,
})

map('n', '<Esc>', function()
  vim.cmd.nohlsearch()
  clear_search_count()
end, 'Clear search highlight and count')

-- Answers the review marker on the cursor line with text. Without insert, it moves on to the next marker.
-- Global so the which-key <Space>m entries can call it through vscode-neovim.lua.
function _G.answer_review_marker(text, insert)
  local line = vim.api.nvim_get_current_line()
  local first, last, underscores
  for s, marker, e in line:gmatch '()`(_+)`()' do
    if is_review_marker(marker) then
      first, last, underscores = s, e - 1, marker
      break
    end
  end
  if not first then
    return
  end

  local row = vim.fn.line '.'
  vim.api.nvim_set_current_line(line:sub(1, first - 1) .. text .. line:sub(last + 1))
  if insert then
    if last == #line then
      vim.cmd 'startinsert!'
    else
      vim.api.nvim_win_set_cursor(0, { row, first - 1 + #text })
      vim.cmd 'startinsert'
    end
    return
  end

  if not is_review_marker(vim.fn.getreg '/') then
    vim.fn.setreg('/', '`' .. underscores .. '`')
  end
  -- No wrap, so the last answer does not jump back up to the legend.
  vim.fn.search(vim.fn.getreg '/', 'W')
  show_search_count()
end

-- Global so a which-key entry can call it through vscode-neovim.lua.
function _G.diff_unstaged_file()
  vscode.eval_async [[
    const git = vscode.extensions.getExtension('vscode.git').exports.getAPI(1);
    const items = git.repositories
      .flatMap((repo) => repo.state.workingTreeChanges)
      .map((change) => ({ label: vscode.workspace.asRelativePath(change.uri), uri: change.uri }));
    if (!items.length) {
      vscode.window.showInformationMessage('No unstaged changes');
      return;
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Unstaged file to diff' });
    if (picked) await vscode.commands.executeCommand('git.openChange', picked.uri);
  ]]
end

-- Space opens the which-key menu, built from these lines. Each typed character is one menu level,
-- and a line without a command names a group.
local space_menu = {
  { ' ', 'Open editors', 'workbench.action.showAllEditors' },
  { 'e', 'Explorer', 'workbench.view.explorer' },
  { 'q', 'Problems panel', 'workbench.actions.view.problems' },
  { 'D', 'Type definition', 'editor.action.goToTypeDefinition' },
  { 'c', '+Code' },
  { 'ca', 'Code action', 'editor.action.quickFix' },
  { 'r', '+Refactor' },
  { 'rn', 'Rename', 'editor.action.rename' },
  { 'd', '+Document' },
  { 'ds', 'Document symbols', 'workbench.action.gotoSymbol' },
  { 'w', '+Workspace' },
  { 'ws', 'Workspace symbols', 'workbench.action.showAllSymbols' },
  { 's', '+Search' },
  { 'sf', 'Search files', 'workbench.action.quickOpen' },
  { 'sg', 'Search by grep', 'workbench.action.findInFiles' },
  { 'sd', 'Search diagnostics', 'workbench.actions.view.problems' },
  { 's.', 'Recent files', 'workbench.action.openRecent' },
  { 'g', '+Git' },
  { 'gy', 'Copy SHA of line commit', 'gitlens.copyShaToClipboard' },
  { 'gd', 'Diff file with working tree', 'git.openChange' },
  { 'gf', 'Pick unstaged file to diff', 'vscode-neovim.lua', args = '_G.diff_unstaged_file()' },
  { 'gp', 'Diff file with previous revision', 'gitlens.diffWithPrevious' },
  { 'gl', 'Diff line commit with previous', 'gitlens.diffLineWithPrevious' },
  { 'gi', 'Open staged changes (index)', 'git.viewStagedChanges' },
  { 'gs', 'Stage change under cursor or selection', 'git.stageSelectedRanges' },
  { 'gu', 'Unstage change under cursor or selection', 'git.unstageSelectedRanges' },
  { 'gS', 'Stage whole file', 'git.stage' },
  { 'gU', 'Unstage whole file', 'git.unstage' },
  { 'gA', 'Stage all changes in repository', 'git.stageAll' },
  { 'gR', 'Unstage all changes in repository', 'git.unstageAll' },
  { 'm', '+Mark review item' },
  { 'mf', 'Fix, then next', 'vscode-neovim.lua', args = "_G.answer_review_marker('f')" },
  { 'md', 'Discuss, then next', 'vscode-neovim.lua', args = "_G.answer_review_marker('d')" },
  { 'ms', 'Skip, then next', 'vscode-neovim.lua', args = "_G.answer_review_marker('s')" },
  { 'mF', 'Fix with a note', 'vscode-neovim.lua', args = "_G.answer_review_marker('f: ', true)" },
  { 'mD', 'Discuss with a note', 'vscode-neovim.lua', args = "_G.answer_review_marker('d: ', true)" },
  { 'mS', 'Skip with a note', 'vscode-neovim.lua', args = "_G.answer_review_marker('s: ', true)" },
  { 'mm', 'Note only', 'vscode-neovim.lua', args = "_G.answer_review_marker('', true)" },
  { 't', '+Tab' },
  { 'ta', 'Close all in group', 'workbench.action.closeEditorsInGroup' },
  { 'ts', 'Close saved in group', 'workbench.action.closeUnmodifiedEditors' },
  { 'ty', 'Copy path', 'workbench.action.files.copyPathOfActiveFile' },
  { 'tr', 'Copy relative path', 'workbench.action.files.copyRelativePathOfActiveFile' },
  { 'tp', 'Pin', 'workbench.action.pinEditor' },
  { 'tu', 'Unpin', 'workbench.action.unpinEditor' },
  { 'tv', 'Open Markdown preview', 'markdown.showPreview' },
}

-- Keys typed straight in Neovim, listed under <Space>k. `map = true` lines are mapped here,
-- the rest come from Vim or the extension. A line without a command is sent to Neovim as keys.
local direct_keys = {
  { 'gr', 'Goto references', 'editor.action.goToReferences', map = true },
  { 'gI', 'Goto implementation', 'editor.action.goToImplementation', map = true },
  { ']d', 'Next diagnostic', 'editor.action.marker.next', map = true },
  { '[d', 'Previous diagnostic', 'editor.action.marker.prev', map = true },
  { '<C-h>', 'Focus left group', 'workbench.action.navigateLeft', map = true },
  { '<C-l>', 'Focus right group', 'workbench.action.navigateRight', map = true },
  { '<C-j>', 'Focus group below', 'workbench.action.navigateDown', map = true },
  { '<C-k>', 'Focus group above', 'workbench.action.navigateUp', map = true },
  { '<C-k><C-d>', 'Format buffer', 'editor.action.formatDocument', map = true },
  { '<C-]>', 'Toggle comment' },
  { 'gd', 'Goto definition', 'editor.action.revealDefinition' },
  { 'gD', 'Peek definition', 'editor.action.peekDefinition' },
  { 'gf', 'Goto declaration', 'editor.action.revealDeclaration' },
  { 'gH', 'Find all references', 'editor.action.referenceSearch.trigger' },
  { 'gO', 'Document symbols', 'workbench.action.gotoSymbol' },
  { 'K', 'Hover', 'editor.action.showHover' },
}

for _, line in ipairs(direct_keys) do
  if line.map then
    map('n', line[1], action(line[3]), line[2])
  end
end

local function build_menu()
  local root = {}
  for _, line in ipairs(space_menu) do
    local path = vim.fn.split(line[1], '\\zs')
    local level = root
    for i = 1, #path - 1 do
      local group = vim.iter(level):find(function(item)
        return item.key == path[i]
      end)
      level = group.bindings
    end
    local item = { key = path[#path], name = line[2] }
    if line[3] then
      item.type, item.command, item.args = 'command', line[3], line.args
    else
      item.type, item.bindings = 'bindings', {}
    end
    table.insert(level, item)
  end

  local keys = { key = 'k', name = '+Keys outside Space', type = 'bindings', bindings = {} }
  for _, line in ipairs(direct_keys) do
    local item = { key = line[1], name = line[2], type = 'command', command = line[3] }
    if not line[3] then
      item.command, item.args = 'vscode-neovim.send', line[1]
    end
    table.insert(keys.bindings, item)
  end
  table.insert(root, keys)
  return root
end

-- Written to the global settings only when it changed, so Settings Sync carries it to other machines.
local synced, err = pcall(function()
  local menu = build_menu()
  if not vim.deep_equal(vscode.get_config 'whichkey.bindings', menu) then
    -- A table value means a list of values here, so name and value both go in lists.
    vscode.update_config({ 'whichkey.bindings' }, { menu }, 'global')
  end
end)
if not synced then
  vim.notify('which-key menu not synced: ' .. err, vim.log.levels.ERROR)
end
map({ 'n', 'x' }, '<Space>', action 'whichkey.show', 'Which-key menu')

-- Toggle comment with Ctrl+¨ (sends <C-]> on a Norwegian keyboard).
-- Overrides the extension's <C-]> goto-definition; gd still does that.
vim.keymap.set('n', '<C-]>', 'gcc', { remap = true, desc = 'Toggle comment' })
vim.keymap.set('x', '<C-]>', 'gc', { remap = true, desc = 'Toggle comment' })

-- Norwegian keyboard: ø/æ/Ø/Æ as brackets, plus Alt+ø style chords.
-- Insert mode is VS Code's, so the insert-mode variants live in keybindings.json.
vim.opt.langmap = 'ø[,æ],Ø{,Æ}'
vim.keymap.set({ 'n', 'v', 'o' }, '<M-ø>', '[', { remap = true, desc = 'Norwegian [' })
vim.keymap.set({ 'n', 'v', 'o' }, '<M-æ>', ']', { remap = true, desc = 'Norwegian ]' })
vim.keymap.set({ 'n', 'v', 'o' }, '<M-Ø>', '{', { remap = true, desc = 'Norwegian {' })
vim.keymap.set({ 'n', 'v', 'o' }, '<M-Æ>', '}', { remap = true, desc = 'Norwegian }' })

-- langmap has a multibyte bug for f/t/r, so those get explicit mappings.
for _, char in ipairs { 'ø', 'æ', 'Ø', 'Æ' } do
  local target = ({ ['ø'] = '[', ['æ'] = ']', ['Ø'] = '{', ['Æ'] = '}' })[char]
  for _, key in ipairs { 'f', 'F', 't', 'T' } do
    vim.keymap.set({ 'n', 'v', 'o' }, key .. char, key .. target)
  end
  vim.keymap.set('n', 'r' .. char, 'r' .. target)
end

-- Swap ; and , for f/t repeat
vim.keymap.set({ 'n', 'v', 'o' }, ',', ';', { desc = 'Repeat f/t forward' })
vim.keymap.set({ 'n', 'v', 'o' }, ';', ',', { desc = 'Repeat f/t backward' })
