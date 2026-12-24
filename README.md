# Contagroups

Contagroups automatically organises Firefox tabs into native tab groups by container. Firefox keeps each container’s cookies and sign-ins separate. Contagroups keeps the tabs together in each window.

## Installation and updates

Download the latest Mozilla-signed release from [GitHub Releases](https://github.com/SpookyRoger/contagroups/releases) or directly via the permanent installation link:

- [contagroups.xpi (latest)](https://github.com/SpookyRoger/contagroups/releases/latest/download/contagroups.xpi)

Install it in Firefox through **Add-ons and themes → ⚙ → Install Add-on From File…**. The extension requires Firefox 153 or later.

Contagroups uses Firefox’s native automatic update mechanism. The manifest points to the permanent update feed:

- `https://github.com/SpookyRoger/contagroups/releases/latest/download/updates.json`

Each update entry references a version-specific signed XPI asset and its SHA-256 hash. With automatic add-on updates enabled in Firefox, subsequent signed releases install automatically without any custom update checker or telemetry.

## Using Contagroups

Right-click **+** and choose a container. Contagroups adds the tab to the matching group in that window or creates a group for it. Existing ungrouped, unpinned container tabs are organised when the extension starts. Removing Contagroups leaves the native groups in place.

To move a fresh default tab into a managed container group, press Ctrl+T, wait for the standard Firefox new-tab page to load, then drag the tab into the group. Check the container name in the address bar before typing. Closing the last tab removes the group heading.

## Existing groups

Contagroups 0.3 reuses a single group in the same window when its title exactly matches the container name and every tab belongs to that container. It preserves the group's colour and moves tabs from a recognised same-name managed duplicate into it. If the name is taken but there is no unique compatible group and no managed destination, new tabs stay ungrouped. Rename the conflicting group to resolve this. Existing pages keep their original containers.

## Renamed or recoloured containers

When you rename or recolour a container, its managed groups in every window follow. A group title or colour you changed yourself, or one kept from an existing group, stays as it is. Groups that Contagroups does not manage are never changed.

## Restart recovery

Enable **Open previous windows and tabs** in Firefox Settings → General. Firefox saves and reopens the actual tabs and groups. Contagroups tags managed tabs with their container ID in Firefox session data. On startup it checks the restored members and resumes managing groups whose members all carry the matching tag. Windows that Firefox restores later, for example with **Restore Previous Session** or **Reopen Closed Window**, are recovered the same way as they appear. The group title and old numeric ID are irrelevant. Unmarked groups are eligible for the name and container matching described above. Mixed groups are left alone. A cleared session or closed group cannot be reconstructed from the tags.

## Limits

Ordinary default tabs stay ungrouped. Firefox reports group changes without identifying the gesture. A matching group change can trigger the swap even without a mouse drag. Custom new-tab pages are unsupported. Text still in the address bar is invisible to extensions. A navigation that starts before the swap finishes can use the original account. For sensitive pages, choose the container directly from **+**.

The tabs permission checks the current URL for about:newtab. Cookies and contextualIdentities select the container. TabGroups controls the native groups. The sessions permission allows tagging restored tabs and also grants access to recently closed tabs, which the extension never queries. Storage keeps group IDs and store IDs in session memory. No host access, cookie reads, network interception or URL logs.

## Optional Firefox sidebar styling

<img src="sidebar/preview.png" width="244" alt="Work and Personal groups as tinted cards in Firefox 162 with sample titles"> <img src="sidebar/collapsed.png" width="244" alt="Collapsed Work card above the expanded Personal card">

Pinned tabs keep their native appearance with larger tiles and 24 px icons in the expanded vertical sidebar.

![Pinned tabs before and after](sidebar/pinned.png)

Each group is a card tinted with the group colour, and its name uses the same colour. The arrow shows whether the group is open or collapsed. The tint is hidden while tabs are being dragged. Each dot uses the tab's actual container colour. Ordinary tabs have no dot. Firefox still shows the active tab and hidden tab count when applicable. This applies to all groups in the expanded vertical sidebar, even when Contagroups is disabled. The icon-only sidebar, horizontal tabs and forced colours keep Firefox’s styling.

1. In Firefox open `about:support` and open the **Profile Directory**.
2. Create a folder named `chrome` there if needed. Copy [userChrome.css](sidebar/userChrome.css) into it. If you already have a `userChrome.css`, append the stylesheet contents to it to preserve your customisations.
3. In `about:config`, set `toolkit.legacyUserProfileCustomizations.stylesheets` to `true`.
4. Fully quit Firefox and reopen it.

To undo, remove just the added CSS and restart. This is a profile customisation separate from the XPI. Firefox updates may change the selectors. See [Mozilla's customisation notes](https://support.mozilla.org/en-US/kb/firefox-advanced-customization-and-configuration).


## Tests

Run `node --test test/drag.mjs` for the simulated extension checks and `node --test ci/test.mjs` for the release tooling checks. Run `python3 test/restart.py` from the repository root for the two-launch Firefox ESR test. It uses an isolated profile and needs `firefox-esr` 153 or later on your `PATH`. GitHub Actions runs all of these on pull requests, pushes to `main` and release tags.

## Releasing

Pushes to `main` run the test suite, validate `extension/manifest.json`, lint the extension with Mozilla’s self-hosted linter (`web-ext lint --self-hosted`), and build and verify the unsigned package. Ordinary commits to `main` are never submitted to Mozilla.

To publish a new signed release:

1. Update `version` in `extension/manifest.json`, commit your changes, and push to `main`:
   ```bash
   git push origin main
   ```
2. Wait for the `Firefox` GitHub Actions workflow on `main` to pass.
3. Create and push a matching tag, replacing `X.Y.Z` with the new version from `extension/manifest.json`. Use a version that has never been tagged, even if its release failed:
   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

The tag workflow verifies that the tag matches `extension/manifest.json` and increases over the previous release, submits `extension/` to Mozilla for unlisted signing, verifies the signed XPI against the source tree, calculates its SHA-256 hash, generates `updates.json`, publishes both `contagroups.xpi` and `updates.json` to a GitHub Release, and verifies anonymous public downloads of both assets.

Keep `browser_specific_settings.gecko.id` unchanged across releases, never force-push release tags, and never overwrite previously published releases.

## Licence

Contagroups is available under the [MIT License](LICENSE).
