# IG Downloader

A browser extension that adds a download button to Instagram posts, reels, and stories. It saves photos and videos in a separate folder for each account.

## Preview

<img src="./images/preview.png" alt="IG Downloader popup with a download button, folder settings, and recent downloads" width="300">

## Features

- Save photos, videos, reels, and regular stories.
- Download all slides in a carousel with one click.
- Download posts from their thumbnails or use **Download all** on a profile.
- Change the save folder, add dates to file names, and see recent downloads.

## Install

Download and extract this project first.

**Chrome, Chromium, Brave, or Edge**

1. Open the browser's Extensions page (for example, `chrome://extensions` or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the folder that contains `manifest.json`.
4. Reload any open Instagram tabs.

**Firefox 128+ (temporary install)**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and select `manifest.json`.
3. Reload Instagram. You'll need to load the extension again after restarting Firefox.

## Use

1. Sign in to Instagram as usual.
2. Open a post, reel, or story and click the download arrow. You can also use **Download current post / reel / story** from the extension popup.
3. Find your files in `Downloads/Instagram/<username>/` by default.

For batch downloads, use **Download all** on a profile. Click it again to stop. If your browser asks where to save every file, turn off that prompt in its download settings.

## Notes

- The extension can only save media your signed-in account can access. Story highlights are not supported.
- Download only content you own or have permission to save.
