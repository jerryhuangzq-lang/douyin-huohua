on run argv
  set needle to item 1 of argv
  set js to item 2 of argv
  tell application "Google Chrome"
    try
      if (count of windows) = 0 then return "__NO_WINDOW__"
    on error
      return "__NO_WINDOW__"
    end try
    try
      set frontTab to active tab of front window
      set frontURL to URL of frontTab as text
      if frontURL contains needle then return execute frontTab javascript js
    end try
    repeat with w in windows
      repeat with t in tabs of w
        set tabURL to ""
        try
          set tabURL to URL of t as text
        end try
        if tabURL contains needle then return execute t javascript js
      end repeat
    end repeat
  end tell
  return "__NO_TAB__"
end run
