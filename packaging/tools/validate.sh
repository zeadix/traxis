#!/bin/sh
exec "${TRAXIS_CLI:-$(dirname "$0")/../xvdata}" validate "$@"
