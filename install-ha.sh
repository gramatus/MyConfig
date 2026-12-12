#!/usr/bin/env bash
# Links MyConfig into the Home Assistant "Advanced SSH & Web Terminal" add-on (Alpine).
# Runs from the add-on's init_commands on every start, because /root is rebuilt each time.
# Packages and init commands reach the add-on's own config through scripts/ha-addon-config.mts.
set -Eeuo pipefail

MYCONFIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PERSISTENT_ZSH_CUSTOM_DIR=/data/zsh-custom
DEVCONTAINERS_THEME_URL=https://raw.githubusercontent.com/devcontainers/features/main/src/common-utils/scripts/devcontainers.zsh-theme
PERSISTENT_BIN_DIR=/data/bin
# Same pin as the agent harness's Vale feature, so prose lints the same as on other machines.
VALE_VERSION=3.24.0
VALE_SHA256_ARM64=104cbd349279e50c4cb40adb70adf345d93cc4a3a0191f9e68bdccb97086b582
VALE_SHA256_X86_64=867534ddb678abca7f214bc4706ead0922bd5252ffe8035fc227013f66c8b214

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
    link "${personal_claude_dir}/keybindings.json" "${HOME}/.claude/keybindings.json"
    link "${personal_claude_dir}/guides" "${HOME}/.claude/guides"
    link "${personal_claude_dir}/hooks" "${HOME}/.claude/hooks"

    # ~/.claude/skills is a real folder holding the Claude app's synced skills, so link per skill.
    mkdir -p "${HOME}/.claude/skills"
    for skill_dir in "${personal_claude_dir}"/skills/*/; do
        link "${skill_dir%/}" "${HOME}/.claude/skills/$(basename "${skill_dir}")"
    done
}

link_claude_json() {
    if [[ -f "${HOME}/.claude.json" && ! -L "${HOME}/.claude.json" && ! -e /data/.claude.json ]]; then
        mv "${HOME}/.claude.json" /data/.claude.json
    fi

    if [[ -e /data/.claude.json ]]; then
        ln -sf /data/.claude.json "${HOME}/.claude.json"
    fi
}

download_vale() {
    local vale_path="$1"
    local arch
    local asset
    local sha256
    local work_dir

    arch="$(uname -m)"
    if [[ "${arch}" == "aarch64" ]]; then
        asset=Linux_arm64 sha256="${VALE_SHA256_ARM64}"
    elif [[ "${arch}" == "x86_64" ]]; then
        asset=Linux_64-bit sha256="${VALE_SHA256_X86_64}"
    else
        printf 'install-ha: no pinned Vale for %s\n' "${arch}" >&2
        return 1
    fi

    work_dir="$(mktemp -d)" || return 1
    curl -fsSL -o "${work_dir}/vale.tar.gz" \
        "https://github.com/vale-cli/vale/releases/download/v${VALE_VERSION}/vale_${VALE_VERSION}_${asset}.tar.gz" \
        && printf '%s  %s\n' "${sha256}" "${work_dir}/vale.tar.gz" | sha256sum -c - > /dev/null \
        && tar -xzf "${work_dir}/vale.tar.gz" -C "${work_dir}" vale \
        && mkdir -p "${PERSISTENT_BIN_DIR}" \
        && mv "${work_dir}/vale" "${vale_path}"
    local download_status=$?
    rm -rf "${work_dir}"
    return "${download_status}"
}

link_vale() {
    local vale_path="${PERSISTENT_BIN_DIR}/vale-${VALE_VERSION}"

    if [[ ! -x "${vale_path}" ]] && ! download_vale "${vale_path}"; then
        printf 'install-ha: Vale %s could not be installed\n' "${VALE_VERSION}" >&2
        return 0
    fi

    ln -sf "${vale_path}" /usr/local/bin/vale
}

update_addon_config() {
    # A failed Supervisor call at boot must not fail the add-on's start.
    node "${MYCONFIG_DIR}/scripts/ha-addon-config.mts" || true
}

link_shell_files
link_zshrc_local
link_oh_my_zsh_custom
link_claude_config
link_claude_json
link_vale
update_addon_config
