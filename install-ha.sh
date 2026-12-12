#!/usr/bin/env bash
# Links MyConfig into the Home Assistant "Advanced SSH & Web Terminal" add-on (Alpine).
# Runs from the add-on's init_commands on every start, because /root is rebuilt each time.
# Packages and init commands reach the add-on's own config through scripts/ha-addon-config.mts.
set -Eeuo pipefail

MYCONFIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PERSISTENT_ZSH_CUSTOM_DIR=/data/zsh-custom
DEVCONTAINERS_THEME_URL=https://raw.githubusercontent.com/devcontainers/features/main/src/common-utils/scripts/devcontainers.zsh-theme

link() {
    local source_path="$1"
    local link_path="$2"

    # ln -sfn would nest the link inside a real directory instead of replacing it.
    if [[ -d "${link_path}" && ! -L "${link_path}" ]]; then
        printf 'install-ha: skipping %s, a real directory is in the way\n' "${link_path}" >&2
        return 0
    fi

    ln -sfn "${source_path}" "${link_path}"
}

link_shell_files() {
    mkdir -p "${HOME}/.config"
    link "${MYCONFIG_DIR}/.zshrc" "${HOME}/.zshrc"
    link "${MYCONFIG_DIR}/.zshenv" "${HOME}/.zshenv"
    link "${MYCONFIG_DIR}/.tmux.conf" "${HOME}/.tmux.conf"
    link "${MYCONFIG_DIR}/scripts" "${HOME}/scripts"
    link "${MYCONFIG_DIR}/.config/nvim.kickstart" "${HOME}/.config/nvim"
}

link_zshrc_local() {
    if [[ ! -e /data/.zshrc.local ]]; then
        printf 'source <(ha completion zsh) && compdef _ha ha\n' > /data/.zshrc.local
    fi

    link /data/.zshrc.local "${HOME}/.zshrc.local"
}

link_oh_my_zsh_custom() {
    local omz_custom_dir="${HOME}/.oh-my-zsh/custom"
    local theme_path="${PERSISTENT_ZSH_CUSTOM_DIR}/devcontainers.zsh-theme"

    mkdir -p "${PERSISTENT_ZSH_CUSTOM_DIR}" "${omz_custom_dir}/plugins" "${omz_custom_dir}/themes"
    if [[ ! -s "${theme_path}" ]]; then
        # Offline at boot must not stop the rest of the links.
        curl -fsSL -o "${theme_path}" "${DEVCONTAINERS_THEME_URL}" || rm -f "${theme_path}"
    fi

    # The image's zsh-autosuggestions package already ships an oh-my-zsh plugin file.
    link /usr/share/zsh/plugins/zsh-autosuggestions "${omz_custom_dir}/plugins/zsh-autosuggestions"
    if [[ -s "${theme_path}" ]]; then
        link "${theme_path}" "${omz_custom_dir}/themes/devcontainers.zsh-theme"
    fi
}

link_claude_config() {
    local personal_claude_dir="${MYCONFIG_DIR}/home/.claude"
    local skill_dir

    # The personal CLAUDE.md and hooks refer to MyConfig by this path.
    mkdir -p /repos
    link "${MYCONFIG_DIR}" /repos/MyConfig

    link "${personal_claude_dir}/CLAUDE.md" "${HOME}/.claude/CLAUDE.md"
    link "${personal_claude_dir}/settings.json" "${HOME}/.claude/settings.json"
    link "${personal_claude_dir}/logging-config.json" "${HOME}/.claude/logging-config.json"
    link "${personal_claude_dir}/guides" "${HOME}/.claude/guides"
    link "${personal_claude_dir}/hooks" "${HOME}/.claude/hooks"

    # ~/.claude/skills is a real folder holding the Claude app's synced skills, so link per skill.
    mkdir -p "${HOME}/.claude/skills"
    for skill_dir in "${personal_claude_dir}"/skills/*/; do
        link "${skill_dir%/}" "${HOME}/.claude/skills/$(basename "${skill_dir}")"
    done
}

update_addon_config() {
    # A failed Supervisor call at boot must not fail the add-on's start.
    node "${MYCONFIG_DIR}/scripts/ha-addon-config.mts" || true
}

link_shell_files
link_zshrc_local
link_oh_my_zsh_custom
link_claude_config
update_addon_config
