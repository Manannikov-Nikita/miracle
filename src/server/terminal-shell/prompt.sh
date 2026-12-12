# A private OSC before the interactive prompt. No prompt text, command buffer
# or history is read. Escape delimiters and never print terminal controls.
_miracle_prompt() {
  local previous=$? wd=$PWD user_home=${HOME-} search_path=${PATH-}
  if [[ "$wd$user_home$search_path" != *[[:cntrl:]]* ]]; then
    wd=${wd//[%]/%25}
    user_home=${user_home//[%]/%25}
    search_path=${search_path//[%]/%25}
    builtin printf '\033]6973;%s;%s;%s;%s\007' "$_miracle_prompt_id" "${wd//;/%3B}" "${user_home//;/%3B}" "${search_path//;/%3B}"
  fi
  return "$previous"
}
