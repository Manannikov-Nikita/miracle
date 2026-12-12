# Restore ZDOTDIR before the user's .zshenv and the system-wide zshrc.
# In particular, macOS sets HISTFILE relative to ZDOTDIR in /etc/zshrc.
_miracle_rc_dir=$ZDOTDIR
_miracle_prompt_id=$MIRACLE_PROMPT_ID
unset MIRACLE_PROMPT_ID
if [[ -v MIRACLE_ZDOTDIR ]]; then
  export ZDOTDIR=$MIRACLE_ZDOTDIR
  unset MIRACLE_ZDOTDIR
else
  unset ZDOTDIR
fi
[[ ! -r ${ZDOTDIR-$HOME}/.zshenv ]] || builtin source "${ZDOTDIR-$HOME}/.zshenv"
if [[ -o rcs ]]; then
  builtin source "$_miracle_rc_dir/prompt.sh"
  precmd_functions+=(_miracle_prompt)
fi
unset _miracle_rc_dir
