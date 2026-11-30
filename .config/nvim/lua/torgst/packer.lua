-- Not loaded: install.sh links ~/.config/nvim to .config/nvim.kickstart, the live config.
-- This file can be loaded by calling `lua require('plugins')` from your init.vim

-- Only required if you have packer configured as `opt`
vim.cmd.packadd('packer.nvim')

local vscode = vim.g.vscode == 1

return require('packer').startup(function(use)
    -- Packer can manage itself
    use 'wbthomason/packer.nvim'
    use 'ThePrimeagen/vim-be-good'

    use 'tpope/vim-commentary'

    use {
        'nvim-telescope/telescope.nvim', tag = '0.1.0',
        -- or                            , branch = '0.1.x',
        requires = { { 'nvim-lua/plenary.nvim' } }
    }

    use 'sainnhe/edge'
    use 'tjdevries/colorbuddy.vim'
    use 'Th3Whit3Wolf/onebuddy'
    use 'Th3Whit3Wolf/one-nvim'
    use 'folke/tokyonight.nvim'
    use 'vigoux/oak'
    use 'mhartington/oceanic-next'
    use 'glepnir/zephyr-nvim'
    use 'ishan9299/modus-theme-vim'

    --   use({
    -- 	  'rose-pine/neovim',
    -- 	  as = 'rose-pine',
    -- 	  config = function()
    -- 		  vim.cmd('colorscheme rose-pine')
    -- 	  end
    --   })

    use({
        "folke/trouble.nvim",
        config = function()
            require("trouble").setup {
                icons = false,
                -- your configuration comes here
                -- or leave it empty to use the default settings
                -- refer to the configuration section below
            }
        end,
        disable = vscode
    })


    use({
        "nvim-treesitter/nvim-treesitter",
        run = ":TSUpdate",
        disable = vscode
    })
    use({ "nvim-treesitter/playground", disable = vscode })
    --   use("theprimeagen/harpoon")
    --   use("theprimeagen/refactoring.nvim")
    use("mbbill/undotree")
    --   use("tpope/vim-fugitive")
    use({ "nvim-treesitter/nvim-treesitter-context", disable = vscode });

    use {
        'VonHeikemen/lsp-zero.nvim',
        --   branch = 'v1.x',
        requires = {
            -- LSP Support
            { 'neovim/nvim-lspconfig' },
            { 'williamboman/mason.nvim' },
            { 'williamboman/mason-lspconfig.nvim' },

            -- Autocompletion
            { 'hrsh7th/nvim-cmp' },
            { 'hrsh7th/cmp-buffer' },
            { 'hrsh7th/cmp-path' },
            { 'saadparwaiz1/cmp_luasnip' },
            { 'hrsh7th/cmp-nvim-lsp' },
            { 'hrsh7th/cmp-nvim-lua' },

            -- Snippets
            { 'L3MON4D3/LuaSnip' },
            { 'rafamadriz/friendly-snippets' },
        },
        disable = vscode
    }
    use { 'torgst/omnisharp-extended-lsp.nvim', branch = 'nodef' }

    use {'neoclide/coc.nvim', branch = 'release', disable = vscode }

    --   use("folke/zen-mode.nvim")
    --   use("github/copilot.vim")
    --   use("eandrju/cellular-automaton.nvim")
    --   use("laytan/cloak.nvim")

    -- use 'mhartington/formatter.nvim'
    use 'jose-elias-alvarez/null-ls.nvim'
    -- use {
    --     'prettier/vim-prettier',
    --     run = 'yarn install',
    --     ft = {'javascript', 'typescript', 'css', 'less', 'scss', 'graphql', 'markdown', 'vue', 'html'},
    --     disable = vscode
    -- }
    use { 'github/copilot.vim', disable = vscode }
    use { 'nvim-tree/nvim-tree.lua', disable = vscode }
end)
