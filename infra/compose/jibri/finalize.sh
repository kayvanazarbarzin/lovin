#!/bin/sh
# Jibri finalize hook (T-543): runs once a recording is fully written, with the session folder as
# its argument. The marker tells the Lavin worker the folder is complete and may be taken in.
set -eu
touch "$1/lavin-finalized"
