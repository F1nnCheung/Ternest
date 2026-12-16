#!/bin/sh
# Runs under the authorization granted at connection time. Stop requests use
# a private file so terminal raw mode / password reads cannot swallow Ctrl+C.
engine=$1
configuration=$2
stop_request=$3
marker=$4
management=$5
child=
stopping=0
terminal_state=$(/bin/stty -g 2>/dev/null) || terminal_state=

stop_engine() {
  stopping=1
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || :
  fi
}

trap stop_engine INT TERM HUP
if [ -f "$stop_request" ]; then
  exit 0
fi
printf '\n%s\n' "${marker}_SUPERVISOR_READY"
# Background commands otherwise inherit /dev/null as stdin in noninteractive sh.
exec 3<&0
"$engine" --config "$configuration" --management "$management" unix --management-client --management-query-passwords --management-hold <&3 &
child=$!
exec 3<&-
while kill -0 "$child" 2>/dev/null; do
  if [ "$stopping" -eq 0 ] && [ -f "$stop_request" ]; then
    stop_engine
  fi
  /bin/sleep 0.2
done
wait "$child"
status=$?
if [ -n "$terminal_state" ]; then
  /bin/stty "$terminal_state" 2>/dev/null || :
fi
# Preserve the engine status; the caller handles intentional auth cancellation.
if [ "$stopping" -eq 1 ] && [ "$status" -ne 0 ]; then
  printf '\n%s\n' "${marker}_STOP_FAILED"
fi
exit "$status"
