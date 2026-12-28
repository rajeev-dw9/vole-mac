#!/bin/bash
# Fake engine: this file only has to exist. The app shows its Installers page
# when the engine ships bin/installer.sh; the fake's entry script answers
# `installer --dry-run` itself.
exit 0
