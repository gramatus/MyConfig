# For å komme i gang i WSL

```powershell
$NewDistributionName = "Debian_gramatus";
$SourceFile = "C:\wsl\2023-10-01 Default Debian.tar"
wsl --import $NewDistributionName "C:\wsl\instances\$NewDistributionName" $SourceFile
wsl -d Debian_gramatus
```

```shell
username="gramatus"
sudo apt install -y openssl
useradd --create-home --user-group --groups  adm,dialout,cdrom,floppy,sudo,audio,dip,video,plugdev,netdev,users --password $(read -sp Password: pw ; echo $pw | openssl passwd -1 -stdin) $username
sudo echo -e "[user]\ndefault=$username" >> /etc/wsl.conf
exit
```

```powershell
wsl -d Debian_gramatus
```

For å kunne koble til GitHub og klone repo (dette baserer seg på å ha Git credentials lokalt i WSL, men se neste seksjon for et bedre alternativ):

```shell
github_user=gramatus

sudo apt-get update
sudo apt-get install -y curl wget jq
gcm_download_url=$(curl https://api.github.com/repos/git-ecosystem/git-credential-manager/releases/latest | jq '.assets[] | select((.name|startswith("gcm-linux_amd64")) and (.name|endswith(".deb"))) | .browser_download_url' -r)
gcm_filename=$(curl https://api.github.com/repos/git-ecosystem/git-credential-manager/releases/latest | jq '.assets[] | select((.name|startswith("gcm-linux_amd64")) and (.name|endswith(".deb"))) | .name' -r)
wget $gcm_download_url
sudo dpkg -i $gcm_filename
sudo apt-get install -y pass
# export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 # Might be needed, might not be needed
git-credential-manager configure
userid=$(whoami)
# We don't want a passphrase because we want to use the key in automated scripts, including when starting our shell.
# Since we are only the key inside WSL on computers that should be properly secured, this should be fine.
# If you more security, you can remove `--batch --passphrase ''` to use a passphrase
export GPG_TTY=$(tty) # If using a passphrase, you need to set this to ensure you get the prompt when your key is used
gpg --batch --passphrase '' --quick-gen-key $userid
pass init $userid
git config --global credential.credentialStore gpg
sudo mkdir /repos
cd /repos
sudo chown $userid:$userid .
```

For å kunne koble til GitHub og klone repo (dette baserer seg på å dele Git credentials med Windows):

```shell
sudo apt-get install -y git curl wget jq
git config --global credential.helper "/mnt/c/Program\ Files/Git/ucrt64/bin/git-credential-manager.exe"
sudo mkdir /repos
cd /repos
userid=$(whoami)
sudo chown $userid:$userid .
```

For å kjøre dotfiles:

```shell
cd /repos
# git config --global credential.guiPrompt false
git clone https://github.com/torgst/MyConfig.git
cd MyConfig/
./install.sh
```

# home

Files that `install.sh` symlinks into `$HOME`, laid out under the path they get installed to — `home/.claude/settings.json` becomes `~/.claude/settings.json`, and so on.

This exists to keep user-level config out of `.claude/` at the repo root. A shared agent harness takes that directory over: it replaces `settings.json`, `hooks/`, `agents/`, `commands/` and `rules/` with symlinks into its own gitignored checkout. Anything personal left there is either overwritten or blocks the link. Put user-level Claude config in `home/.claude/`, and let `.claude/` belong entirely to whatever harness the repo uses.

# Neovim

The live Neovim config is `.config/nvim.kickstart`. `install.sh` symlinks it to `~/.config/nvim`, so edit keymaps and plugins there. `.config/nvim` i an older config that Neovim never loads. `primeconfig/nvim` is just the config I originally copied. Each of their Lua files starts with a comment that says so.

# primeconfig

This directory contains a Neovim configuration based on [ThePrimeagen's init.lua](https://github.com/ThePrimeagen/init.lua), kept here as a reference and starting point.
