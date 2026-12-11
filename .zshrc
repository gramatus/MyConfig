# If you come from bash you might have to change your $PATH.
# export PATH=$HOME/bin:/usr/local/bin:$PATH

# Skip ALL shell config for non-interactive shells, AND for shells spawned
# only to capture env via `zsh -c <string>` (or `-ic`/`-lic`). VS Code's
# Claude Code extension uses `zsh -lic 'printenv PATH'` on every webview
# init; without the second check the install-extension retry block below
# runs synchronously for 6+s and starves the extension host event loop,
# blowing the WebSocket heartbeat. See docs/codespace-claude-extension-loop.md
[[ ! -o interactive || -n "$ZSH_EXECUTION_STRING" ]] && return

# ============================================================================
# Daily Logging Helper
# ============================================================================
# Logs to console only on first trigger each day (per message ID).
_zshrc_log_once() {
    local id="$1"
    local msg="$2"
    local marker_dir="${HOME}/.cache/zshrc_logs"
    local today=$(date +%Y-%m-%d)
    local marker_file="${marker_dir}/${id}-${today}"

    mkdir -p "$marker_dir"
    if [[ ! -f "$marker_file" ]]; then
        echo "[.zshrc] $msg"
        touch "$marker_file"
        find "$marker_dir" -name "${id}-*" ! -name "${id}-${today}" -delete 2>/dev/null
    fi
}

_zshrc_log_once "startup" "Loading zsh config (interactive=$([[ -o interactive ]] && echo yes || echo no), login=$([[ -o login ]] && echo yes || echo no))"

# ============================================================================
# Oh-My-Zsh Configuration
# ============================================================================
# Path to your oh-my-zsh installation.
export ZSH=$HOME/.oh-my-zsh

# Set name of the theme to load --- if set to "random", it will
# load a random theme each time oh-my-zsh is loaded, in which case,
# to know which specific one was loaded, run: echo $RANDOM_THEME
# See https://github.com/ohmyzsh/ohmyzsh/wiki/Themes
ZSH_THEME="devcontainers"

# Set list of themes to pick from when loading at random
# Setting this variable when ZSH_THEME="devcontainers"
# a theme from this variable instead of looking in $ZSH/themes/
# If set to an empty array, this variable will have no effect.
# ZSH_THEME_RANDOM_CANDIDATES=( "robbyrussell" "agnoster" )

# Uncomment the following line to use case-sensitive completion.
# CASE_SENSITIVE="true"

# Uncomment the following line to use hyphen-insensitive completion.
# Case-sensitive completion must be off. _ and - will be interchangeable.
# HYPHEN_INSENSITIVE="true"

# Uncomment one of the following lines to change the auto-update behavior
# zstyle ':omz:update' mode disabled  # disable automatic updates
# zstyle ':omz:update' mode auto      # update automatically without asking
# zstyle ':omz:update' mode reminder  # just remind me to update when it's time

# Uncomment the following line to change how often to auto-update (in days).
# zstyle ':omz:update' frequency 13

# Uncomment the following line if pasting URLs and other text is messed up.
# DISABLE_MAGIC_FUNCTIONS="true"

# Uncomment the following line to disable colors in ls.
# DISABLE_LS_COLORS="true"

# Uncomment the following line to disable auto-setting terminal title.
# DISABLE_AUTO_TITLE="true"

# Uncomment the following line to enable command auto-correction.
# ENABLE_CORRECTION="true"

# Uncomment the following line to display red dots whilst waiting for completion.
# You can also set it to another string to have that shown instead of the default red dots.
# e.g. COMPLETION_WAITING_DOTS="%F{yellow}waiting...%f"
# Caution: this setting can cause issues with multiline prompts in zsh < 5.7.1 (see #5765)
# COMPLETION_WAITING_DOTS="true"

# Uncomment the following line if you want to disable marking untracked files
# under VCS as dirty. This makes repository status check for large repositories
# much, much faster.
# DISABLE_UNTRACKED_FILES_DIRTY="true"

# Uncomment the following line if you want to change the command execution time
# stamp shown in the history command output.
# You can set one of the optional three formats:
# "mm/dd/yyyy"|"dd.mm.yyyy"|"yyyy-mm-dd"
# or set a custom format using the strftime function format specifications,
# see 'man strftime' for details.
# HIST_STAMPS="mm/dd/yyyy"

# Would you like to use another custom folder than $ZSH/custom?
# ZSH_CUSTOM=/path/to/new-custom-folder

# Which plugins would you like to load?
# Standard plugins can be found in $ZSH/plugins/
# Custom plugins may be added to $ZSH_CUSTOM/plugins/
# Example format: plugins=(rails git textmate ruby lighthouse)
# Add wisely, as too many plugins slow down shell startup.
plugins=(
    git
    zsh-autosuggestions
)

_zshrc_log_once "omz" "Loading Oh-My-Zsh (theme=$ZSH_THEME, plugins: ${plugins[*]})"
source $ZSH/oh-my-zsh.sh

# ============================================================================
# User Configuration
# ============================================================================
# export MANPATH="/usr/local/man:$MANPATH"

# You may need to manually set your language environment
# export LANG=en_US.UTF-8

# Preferred editor for local and remote sessions
# if [[ -n $SSH_CONNECTION ]]; then
#   export EDITOR='vim'
# else
#   export EDITOR='mvim'
# fi

# Compilation flags
# export ARCHFLAGS="-arch x86_64"

# Set personal aliases, overriding those provided by oh-my-zsh libs,
# plugins, and themes. Aliases can be placed here, though oh-my-zsh
# users are encouraged to define aliases within the ZSH_CUSTOM folder.
# For a full list of active aliases, run `alias`.
#
# Example aliases
# alias zshconfig="mate ~/.zshrc"
# alias ohmyzsh="mate ~/.oh-my-zsh"
DISABLE_AUTO_UPDATE=true
DISABLE_UPDATE_PROMPT=true

# Enable vi mode
bindkey -v
_zshrc_log_once "vi_mode" "Enabled vi mode"

# Save initial folder as WORKSPACE_FOLDER (useful in Codespaces/VSCode/DevContainers)
export WORKSPACE_FOLDER=$PWD
_zshrc_log_once "env" "Set WORKSPACE_FOLDER=$WORKSPACE_FOLDER (PATH is set in .zshenv)"

# Setup aliases
alias cdw="cd $WORKSPACE_FOLDER" # Return to workspace folder
alias cdnc="cd /workspaces/.codespaces/.persistedshare/dotfiles/.config/nvim" # Go to nvim config folder
alias cddot="cd /workspaces/.codespaces/.persistedshare/dotfiles" # Go to dotfiles config folder
alias sp=stack-plan # Stack branches from the commits waiting on the current branch
alias gt=git-tools # Small git helpers for a stack of branches
_zshrc_log_once "my_alias" "My custom aliases: cdw, cdnc, cddot, sp, gt"

# Tab completion for stack-plan; sp completes the same way because zsh expands the alias first.
_stack_plan_refs() {
    local -a refs=(${(f)"$(git for-each-ref --format='%(refname:short)' refs/heads refs/remotes 2>/dev/null)"})
    compadd -a refs
}
_stack_plan() {
    local -a commands=(
        'export:write the plan file'
        'save:write notes from the plan'
        'preview:save, then preview the rebase'
        'apply:save, then rebase the stack'
        'continue:git rebase --continue after a stop or a conflict, then verify once done'
        'todo:show what is left of the todo of the rebase in progress'
        'prepare:record the pre-rebase tip before a rebase run by hand'
        'verify:compare the stack with the pre-rebase tip'
        'cut:check that cutting the stack at a branch loses no work'
        'sync:check putting the stack on its origin copies, with local work on top'
        'extract:check copying each __ branch off the stack, onto its name without the prefix'
        'extractable:list the branches that could become __ branches'
        'mark:rename branches to their __ names and export the plan with them as one block'
        'unmark:undo mark, deleting each extracted copy that matches its source'
        'mode:show or set what export lists'
        'snapshot:record the stack, the notes, the config and the plan so restore can put them back'
        'restore:put back what a snapshot recorded, the latest by default'
        'generate-commands:write branchcommands.md with the PR review, summary and create lines'
        'push-commands:print the commands that bring origin in line with the stack'
        'recover:check recreating the stack of a fresh wip from the open PRs'
        'backup:take a snapshot and push it to origin in place of the previous backup'
    )
    if (( CURRENT == 2 )); then
        _describe 'command' commands
        return
    fi
    if [[ $words[2] == snapshot || $words[2] == restore ]]; then
        local -a stamps=(${(fu)"$(git for-each-ref --format='%(refname)' refs/stackplan-snapshot 2>/dev/null | cut -d/ -f3)"})
        local -a snapflags=('(-n --dry-run)'{-n,--dry-run}'[only compare with the snapshot]')
        [[ $words[2] == snapshot ]] && snapflags=('--list[show the snapshots]' '--drop[remove the named snapshots]')
        [[ $words[2] == restore ]] && snapflags+=('--origin[put back the backup of the checked-out wip from origin]' '(-f --anyway)'{-f,--anyway}'[with --origin: restore although wip holds commits the backup lacks]')
        shift words
        (( CURRENT-- ))
        _arguments '(-b --base)'{-b,--base}'[base ref, default origin/main]:ref:_stack_plan_refs' \
            $snapflags \
            "*:stamp:(${stamps})"
        return
    fi
    if [[ $words[2] == cut ]]; then
        shift words
        (( CURRENT-- ))
        _arguments '(-b --base)'{-b,--base}'[base ref, default origin/main]:ref:_stack_plan_refs' \
            '--apply[do the cut once the check passes]' '(-f --anyway)'{-f,--anyway}'[cut despite a finding]' \
            '--no-edit[open no editor, and pause before the first pick]' \
            '--merged[drop every __ branch that has landed]' \
            '*:branch:_stack_plan_refs'
        return
    fi
    if [[ $words[2] == mark || $words[2] == unmark ]]; then
        local -a markflags=()
        [[ $words[2] == unmark ]] && markflags=('(-f --anyway)'{-f,--anyway}'[delete a copy that differs from its source]')
        shift words
        (( CURRENT-- ))
        _arguments '(-b --base)'{-b,--base}'[base ref, default origin/main]:ref:_stack_plan_refs' \
            '(-n --dry-run)'{-n,--dry-run}'[show the renames without making them]' \
            $markflags \
            '*:branch:_stack_plan_refs'
        return
    fi
    if [[ $words[2] == mode ]]; then
        (( CURRENT == 3 )) && compadd full short
        return
    fi
    local -a flags=('(-b --base)'{-b,--base}'[base ref, default origin/main]:ref:_stack_plan_refs')
    case $words[2] in
        apply|a) flags+=('(-f --anyway)'{-f,--anyway}'[rebase despite a predicted conflict]' '--no-edit[open no editor, and pause before the first pick]') ;;
        continue|c) flags+=('--no-edit[keep the messages git suggests, opening no editor]') ;;
        save|s|preview|p|verify|v) flags+=('(-n --dry-run)'{-n,--dry-run}'[show what would change]') ;;
        sync) flags+=('--apply[do the sync once the check passes]' '(-f --anyway)'{-f,--anyway}'[sync despite a finding]' '--no-fetch[skip fetching and pruning origin first]' '--no-edit[open no editor, and pause before the first pick]') ;;
        extract|x) flags+=('--apply[move the branches once the check passes]' '(-f --anyway)'{-f,--anyway}'[move the clean ones despite a finding]' '--rebase[rebuild copies that sit on an older base on its current tip]' '--no-edit[with --from-copy: open no editor, and pause before the first pick]') ;;
        extractable) flags+=('--json[print the candidates as JSON]' '--upto[test only the branches up to this one]:branch:_stack_plan_refs') ;;
        recover) flags+=('--apply[create the branches once the check passes]') ;;
    esac
    shift words
    (( CURRENT-- ))
    _arguments $flags
}
compdef _stack_plan stack-plan

_git_tools() {
    local -a commands=(
        'branch-of:find the branch holding a commit, by part of its subject'
        'stack:list the stack branches, bottom to top'
        'tips:show the commit at each branch tip, newest first'
        'sync-check:compare each stack branch with origin'
    )
    if (( CURRENT == 2 )); then
        _describe 'command' commands
        return
    fi
    local base=origin/main
    (( ${words[(I)(-b|--base)]} )) && base=${words[${words[(I)(-b|--base)]} + 1]}
    local -a flags=('(-b --base)'{-b,--base}'[where the search starts, default origin/main]:ref:_stack_plan_refs')
    case $words[2] in
        branch-of|bo)
            local -a subjects=(${(f)"$(git log --format=%s $base..HEAD 2>/dev/null)"})
            # The matcher lets the typed text match anywhere in a subject, ignoring case.
            flags+=(":subject:{compadd -M 'm:{a-zA-Z}={A-Za-z} l:|=* r:|=*' -a subjects}")
            ;;
        stack|s|tips|t|sync-check|sc) ;;
        *) return ;;
    esac
    shift words
    (( CURRENT-- ))
    _arguments $flags
}
compdef _git_tools git-tools
_zshrc_log_once "omz_alias" "OMZ git aliases: see ~/.oh-my-zsh/plugins/git/README.md or run 'omz plugin info git'"

# Check that display variable is set (not sure if this is smart and/or right)
# if [ "x$DISPLAY" = "x" ] && [ "x$CODESPACES" != "xtrue" ] # Concatenate something to the variable and see if the result is only that something
# then
#    export DISPLAY=:0
# fi
# ============================================================================
# Clipboard Support (is XCLIP working?)
# ============================================================================
echo "test"|xclip 2> /dev/null && export xclip_working=true || export xclip_working=false
_zshrc_log_once "xclip" "Clipboard support: xclip_working=$xclip_working"

# ============================================================================
# Application-Specific Settings
# ============================================================================
# GnistPortal: Disable .NET error handler middleware for cleaner dev output
export DisableErrorHandlerMiddleware=true
_zshrc_log_once "gnist" "Set DisableErrorHandlerMiddleware=true"

# ============================================================================
# For codespaces, installing extensions in dotfiles doesn't work as code is not "connected properly" yet. This is a hack to handle that.
# ============================================================================
if [[ "$CODESPACES" == "true" ]]; then
    install_vscode_extension() {
        local extension_id="$1"

        # Check if extension directory exists and extension is installed
        if [[ ! -d ~/.vscode-remote/extensions ]] || \
           [[ -z $(find ~/.vscode-remote/extensions -maxdepth 1 -name "${extension_id}-*" 2>/dev/null) ]]; then
            code --install-extension "$extension_id" 2>&1 || \
                echo "Note: $extension_id will be installed when VS Code connects"
        fi
    }

    # Read extension list from install.sh to keep them in sync
    local dotfiles_dir="/workspaces/.codespaces/.persistedshare/dotfiles"
    if [[ -f "$dotfiles_dir/install.sh" ]]; then
        while IFS= read -r extension; do
            [[ -n "$extension" ]] && install_vscode_extension "$extension"
        done < <(grep -oP 'code --install-extension "\K[^"]+' "$dotfiles_dir/install.sh" 2>/dev/null)
    fi
fi

# ============================================================================
# Other stuff
# ============================================================================
# Set nvim as default editor
export EDITOR=nvim
export VISUAL=nvim
export GIT_EDITOR=nvim
_zshrc_log_once "editor" "Set EDITOR=nvim"

# ============================================================================
# Auto-start tmux (the check at the top means it does not start in interactive terminals)
# ============================================================================
if [[ -z "$TMUX" ]]; then
    # To connect existing session: Ctrl-b s
    # tmux new-session
    # Use exec to *replace* the current zsh-session. I.e., without `exec`, you will return to zsh when exiting (and you will have one more process).
    #   zsh → tmux → zsh (inside tmux)
    # Hoever, I prefer to be able to exit out to zsh (I think)
    # exec tmux new-session
fi

# Machine-only config, created empty by install.sh and never tracked
if [[ -r ~/.zshrc.local ]]; then
    source ~/.zshrc.local
    _zshrc_log_once "local" "Loaded ~/.zshrc.local"
fi
