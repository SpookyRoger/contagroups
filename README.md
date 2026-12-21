# Contagroups

Contagroups automatically organises Firefox tabs into native tab groups by container. Firefox keeps each container’s cookies and sign-ins separate. Contagroups keeps the tabs together in each window.

## Installation and updates

**The first Mozilla-signed release is pending.** This repository currently contains the source code. Automatic updates are not configured yet.

The planned distribution channel is [GitHub Releases](https://github.com/SpookyRoger/contagroups/releases). Once the first signed release is available, download `contagroups.xpi` and install it in Firefox through **Add-ons and themes → ⚙ → Install Add-on From File…**. The extension requires Firefox 153 or later.

The release plan is to use GitHub Actions to test and package each version, submit it to Mozilla for unlisted signing, and publish the signed XPI and update manifest. With that feed in place and automatic updates enabled, Firefox will install subsequent versions automatically.

## Using Contagroups

Right-click **+** and choose a container. Contagroups adds the tab to the matching group in that window or creates a group for it. Existing ungrouped, unpinned container tabs are organised when the extension starts. Removing Contagroups leaves the native groups in place.

To move a fresh default tab into a managed container group, press Ctrl+T, wait for the standard Firefox new-tab page to load, then drag the tab into the group. Check the container name in the address bar before typing. Closing the last tab removes the group heading.

## Existing groups

Contagroups 0.3 reuses a single group in the same window when its title exactly matches the container name and every tab belongs to that container. It preserves the group's colour and moves tabs from a recognised same-name managed duplicate into it. If the name is taken but there is no unique compatible group and no managed destination, new tabs stay ungrouped. Rename the conflicting group to resolve this. Existing pages keep their original containers.

## Restart recovery

Enable **Open previous windows and tabs** in Firefox Settings → General. Firefox saves and reopens the actual tabs and groups. Contagroups tags managed tabs with their container ID in Firefox session data. On startup it checks the restored members and resumes managing groups whose members all carry the matching tag. The group title and old numeric ID are irrelevant. Unmarked groups are eligible for the name and container matching described above. Mixed groups are left alone. A cleared session or closed group cannot be reconstructed from the tags.

## Limits

Ordinary default tabs stay ungrouped. Firefox reports group changes without identifying the gesture. A matching group change can trigger the swap even without a mouse drag. Custom new-tab pages are unsupported. Text still in the address bar is invisible to extensions. A navigation that starts before the swap finishes can use the original account. For sensitive pages, choose the container directly from **+**.

The tabs permission checks the current URL for about:newtab. Cookies and contextualIdentities select the container. TabGroups controls the native groups. The sessions permission allows tagging restored tabs and also grants access to recently closed tabs, which the extension never queries. Storage keeps group IDs and store IDs in session memory. No host access, cookie reads, network interception or URL logs.

## Optional Firefox sidebar styling

![Expanded vertical tabs in Firefox ESR with sample titles](sidebar/preview.png) ![Collapsed Work group above expanded Personal group](sidebar/collapsed.png)

Pinned tabs keep their native appearance with larger tiles and 24 px icons in the expanded vertical sidebar.

![Pinned tabs before and after](sidebar/pinned.png)

The frame and label use the group colour. Each dot uses the tab's actual container colour. Ordinary tabs have no dot. Collapsed groups keep a thin outline and centred title. Firefox still shows the active tab and hidden tab count when applicable. This applies to all groups in the expanded vertical sidebar, even when Contagroups is disabled. The icon-only sidebar, horizontal tabs and forced colours keep Firefox’s styling.

1. In Firefox open `about:support` and open the **Profile Directory**.
2. Create a folder named `chrome` there if needed. Copy [userChrome.css](sidebar/userChrome.css) into it. If you already have a `userChrome.css`, append the stylesheet contents to it to preserve your customisations.
3. In `about:config`, set `toolkit.legacyUserProfileCustomizations.stylesheets` to `true`.
4. Fully quit Firefox and reopen it.

To undo, remove just the added CSS and restart. This is a profile customisation separate from the XPI. Firefox updates may change the selectors. See [Mozilla's customisation notes](https://support.mozilla.org/en-US/kb/firefox-advanced-customization-and-configuration).


## Tests

Run `node --test test/drag.mjs` for the simulated checks. Run `python3 test/restart.py` from the repository root for the two-launch Firefox ESR test. It uses an isolated profile.
