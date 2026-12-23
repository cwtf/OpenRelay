# Reply R

OpenRelay's icon combines a white speech bubble and the letter R in one silhouette on blue (`#315bdd`). The lower-left stroke forms the bubble's tail.

- `reply-r.svg`: full rounded-square app icon.
- `reply-r-mark.svg`: white mark on a transparent background.
- `../../tools/build-icons.py`: shared geometry and asset generator (Python + Pillow).

Run `python tools/build-icons.py` from the repository root to regenerate the SVGs, desktop ICO/ICNS/PNG, browser extension PNGs and Android launcher and notification resources. Generated assets are checked in so normal builds require no additional tools. Android uses separate background and foreground layers, with the mark inset for launcher masks, plus a monochrome layer for themed icons.
