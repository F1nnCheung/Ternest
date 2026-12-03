#!/bin/sh
case "$1" in
  up)
    if [ -f "$2.fail-start" ]; then
      exit 1
    fi
    : > "$2.active"
    ;;
  down)
    if [ -f "$2.fail-down" ]; then
      exit 1
    fi
    /bin/rm -f "$2.active"
    ;;
  *) exit 2 ;;
esac
