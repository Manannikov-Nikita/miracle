# Restore ZDOTDIR before the user's .zshenv and the system-wide zshrc.
# In particular, macOS sets HISTFILE relative to ZDOTDIR in /etc/zshrc.
if [[ -v MIRACLE_ZDOTDIR ]]; then
  export ZDOTDIR=$MIRACLE_ZDOTDIR
  unset MIRACLE_ZDOTDIR
else
  unset ZDOTDIR
fi
[[ ! -r ${ZDOTDIR-$HOME}/.zshenv ]] || builtin source "${ZDOTDIR-$HOME}/.zshenv"
# Show ambiguous matches below the prompt on the first Tab. The user's
# normal .zshrc can still load its own completion system and key bindings.
if [[ -o interactive && -o rcs ]]; then
  setopt AUTO_LIST ALWAYS_LAST_PROMPT
  unsetopt BASH_AUTO_LIST LIST_AMBIGUOUS MENU_COMPLETE
  if (( $+builtins[compctl] )); then
    compctl -/ cd pushd
  fi
fi
