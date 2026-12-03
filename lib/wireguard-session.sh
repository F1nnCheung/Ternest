engine=$1
configuration=$2
marker=$3
stopping=0
starting=1

disconnect() {
  stopping=1
  if [ "$starting" -eq 1 ]; then
    return
  fi
  if "$engine" down "$configuration"; then
    exit 0
  fi
  printf '\n%s\n' "${marker}_CLEANUP_FAILED"
}

trap disconnect INT TERM HUP
"$engine" up "$configuration"
startup_status=$?
starting=0
if [ "$startup_status" -ne 0 ]; then
  exit "$startup_status"
fi
if [ "$startup_status" -eq 0 ] && [ "$stopping" -eq 0 ]; then
  printf '\n%s\n' "${marker}_READY"
else
  disconnect
fi
while :; do
  /bin/sleep 1
done
