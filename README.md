<div align="center">

<img src="public/icon.png" alt="Kudflix Logo" width="128" style="border-radius: 24px; box-shadow: 0 4px 20px rgba(0,0,0,0.5);" />

# Kudflix

### *Your own movies and shows, in a streaming-service interface. No server, no account, no ads.*

Kudflix is a Windows desktop app that turns the video folders on your PC into a polished, poster-filled library, and plays them with the **mpv** engine. It also has a built-in **Watch Online** tab for YouTube, powered by **yt-dlp**.

[![Latest Release](https://img.shields.io/github/v/release/LeRubix/Rubflix?style=for-the-badge&color=E50914&logo=github)](https://github.com/LeRubix/Rubflix/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?style=for-the-badge&logo=windows)](https://github.com/LeRubix/Rubflix/releases/latest)
[![Player Engine](https://img.shields.io/badge/Player-MPV%20Engine-purple?style=for-the-badge)](https://mpv.io)
[![Online Streaming](https://img.shields.io/badge/Online-yt--dlp-FF0000?style=for-the-badge&logo=youtube)](https://github.com/yt-dlp/yt-dlp)
[![License](https://img.shields.io/badge/License-Open%20Source-brightgreen?style=for-the-badge)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-Rich%20Presence-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://github.com/LeRubix/Rubflix)

<br/>

<a href="https://github.com/LeRubix/Rubflix/releases/latest">
  <img src="https://img.shields.io/badge/⬇%20Download-Latest%20Release-E50914?style=for-the-badge&logo=windows" height="40" />
</a>

<br/><br/>

<img src="screenshots/home.jpg" alt="Kudflix home screen" width="95%" style="border-radius: 12px; box-shadow: 0 10px 40px rgba(0,0,0,0.7);" />

<br/><br/>

| The player | Title details |
| :---: | :---: |
| <img src="screenshots/player.jpg" alt="The player" width="480" /> | <img src="screenshots/details.jpg" alt="Title details" width="480" /> |
| **Watch Online** | **Search and filters** |
| <img src="screenshots/watch-online.jpg" alt="Watch Online tab" width="480" /> | <img src="screenshots/search.jpg" alt="Search with filters" width="480" /> |
| **Your stats** | **Settings** |
| <img src="screenshots/stats.jpg" alt="Stats page" width="480" /> | <img src="screenshots/settings.jpg" alt="Settings" width="480" /> |

</div>

---

## Contents

- [What is Kudflix?](#what-is-kudflix)
- [Getting started](#getting-started)
- [Organising your files](#organising-your-files)
- [Features](#features)
  - [Your library](#your-library)
  - [The player](#the-player)
  - [Watch Online](#watch-online)
  - [Profiles, history and lists](#profiles-history-and-lists)
  - [Recommendations and stats](#recommendations-and-stats)
  - [Discord Rich Presence](#discord-rich-presence)
  - [Make it yours](#make-it-yours)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Your data and privacy](#your-data-and-privacy)
- [Troubleshooting and FAQ](#troubleshooting-and-faq)
- [Building from source](#building-from-source)
- [Contributing](#contributing)
- [Credits](#credits)

---

## What is Kudflix?

Most people with a folder of movies end up choosing between two bad options:

| Option | The catch |
| :--- | :--- |
| **A classic player** (VLC, MPC-HC) | Plays anything, but there's no library: no posters, no "continue watching", no idea which episode you were on. |
| **A media server** (Plex, Jellyfin) | A lovely library, but you need a server running in the background, an account, setup, and sometimes transcoding. |
| **Kudflix** | The library *and* the player in one app. Point it at your folders and you get artwork, descriptions, seasons, resume points and recommendations, with nothing running in the background and nothing to sign up for. |

Everything lives on your PC. Kudflix only goes online to fetch artwork and details for your titles, to check for updates, and when you use the Watch Online tab.

---

## Getting started

### 1. Install

Pick whichever suits you from the [latest release](https://github.com/LeRubix/Rubflix/releases/latest):

- **Installer (`.exe`), recommended.** Run it and Kudflix installs for your user account, with Desktop and Start Menu shortcuts. No admin rights needed.
- **Portable (`.zip`).** Extract it anywhere, even a USB stick, and run `Kudflix.exe`. Nothing is installed.

mpv and yt-dlp come bundled, so there's nothing else to download.

> **Windows SmartScreen** may warn you the first time, because the app isn't code-signed. Click **More info → Run anyway**.

### 2. First launch

1. **Create a profile.** Pick a name and an avatar (or upload your own picture and crop it).
2. **Add your folders.** Open **Settings → Library** and add folders under **Movies**, **TV Shows** and **Anime**. You can add as many as you like, from any drive.
3. **Wait a moment.** Kudflix scans the folders and looks up each title. Posters, backdrops, descriptions, ratings, cast and runtimes fill in as it goes.
4. **Press play.** That's it. From now on the library keeps itself up to date as you add or delete files.

---

## Organising your files

Kudflix understands most release-style file names (`Movie.Name.2019.1080p.BluRay.x264.mkv` works fine), so you don't need to rename everything. A tidy layout still gives the best matches:

```text
Movies/
├── Inception (2010).mkv
└── Interstellar (2014)/
    └── Interstellar.mkv

TV Shows/
├── Breaking Bad/
│   ├── Season 1/
│   │   ├── S01E01.mkv
│   │   └── S01E02.mkv
│   └── Season 2/
│       └── S02E01.mkv
└── Chernobyl/
    └── Chernobyl.S01E01.mkv      <-- season folders are optional

Anime/
└── Frieren/
    └── [Group] Frieren - 01.mkv
```

**Tips**

- **Put a year in movie names** when there's more than one film with that title, e.g. `Dune (1984)` vs `Dune (2021)`.
- **Anime folders** are looked up on AniList as well as TMDB, which matches anime titles and episode numbering far better.
- **Folder of shows.** If you add a folder whose sub-folders are each a series, tick **Folder of shows** next to it in Settings so Kudflix doesn't mistake the whole folder for one show.
- **Wrong match?** Open the title, choose **Edit**, and type in the correct TMDB or AniList ID. See [Fix titles yourself](#fix-titles-yourself).

---

## Features

### Your library

- **Streaming-style home screen** with a big featured banner, **Continue Watching**, **Recommended for You**, **Because you watched…**, genre rows, and separate Movies, TV and Anime pages.
- **Automatic artwork and details** from [TMDB](https://www.themoviedb.org) and [AniList](https://anilist.co): posters, backdrops, plot, cast, directors, release dates, runtimes and ratings, with links out to IMDb.
- **Series pages** with a season picker, episode list, episode thumbnails, titles and runtimes. Mark a single episode, a season or a whole show as watched in one click.
- **Episode thumbnails** are generated from your own files when the online sources don't have any.
- **Auto-sync.** Add, rename or delete a file and the library updates by itself. You can also **Scan now** from Settings.
- **Unplugged drives are fine.** If a folder goes missing (an external drive that isn't connected), its titles and your progress are kept, and come back when the drive does.
- **Search with filters.** Search the whole library and narrow it by genre, media type, release date, length and watched status, sort it any way you like, or hit **Shuffle** when you can't decide.

#### Fix titles yourself

Every title has an **Edit** panel where you can:

- Change the **title, year, genres and description**.
- Use your own **background, logo and poster**, from a file or a link, cropped to fit. Linked images are downloaded once and kept.
- **Search TMDB or AniList** for the right title when the automatic match is wrong, or pick **local info only** (no online lookups at all).
- Use the **series thumbnail for every episode** instead of per-episode images.
- Set a per-show **outro skip** length, so the next-episode prompt appears at the right moment.
- **Reset** everything back to automatic.

### The player

Kudflix plays your files with **mpv**, one of the most capable video players there is, wrapped in a clean full-screen interface.

- **Plays practically anything.** H.264, HEVC, AV1, 10-bit, high-bitrate Blu-ray rips, with hardware decoding.
- **HDR and Dolby Vision** support.
- **Every audio format**, including AC-3, E-AC-3, DTS, DTS-HD, TrueHD, FLAC and Opus. No more silent videos.
- **Proper anime subtitles.** Styled `.ass`/`.ssa` subtitles render exactly as intended, with embedded fonts, positioning and karaoke effects.
- **Audio & subtitle menu** to switch tracks on the fly, plus **subtitle appearance** settings (size, colour, opacity, outline or box background, and position). Your track choices are remembered per title.
- **Scrub-bar previews.** Hover over the timeline to see a thumbnail of that moment before you jump to it.
- **Resume where you left off**, per profile, for every file.
- **Next and previous episode** buttons, and a **Next Episode** prompt near the end of each episode.
- **Playback speed** control.
- **Volume boost up to 150%** for quiet files, and **volume levelling** that lifts quiet films (in stereo only, everywhere, or off).
- **Prefer another player?** Switch on **Use an external player** in Settings to open files in VLC, PotPlayer or anything else, while keeping the Kudflix library.

### Watch Online

A distraction-free YouTube tab, with no browser, account, ads or API key needed.

- **Search** for anything: videos, channels, trailers, music, documentaries.
- **Paste a link.** Any `youtube.com` or `youtu.be` URL starts playing straight away.
- **One-click categories:** Trending, Movie Trailers, Anime Openings, Music, Gaming and Documentaries.
- **Plays in the same mpv player**, in high quality with hardware acceleration.
- **Copy the link** or **open it in your browser** from any result.
- Don't need it? Show the tab as text, as an icon, or hide it entirely in Settings.

### Profiles, history and lists

- **Multiple profiles** for everyone in the house, each with their own progress, watch history, lists, recommendations and stats. Choose from built-in avatars or crop your own picture.
- **Skip "Who's watching?"** and open straight into your profile if you're the only one using it.
- **Watch history.** A full log of what you watched and when. Edit the date of an entry, remove entries, or add things you watched before using Kudflix with **Add from library** (it even finds titles you'd already partly watched).
- **Custom lists.** Make as many lists as you want ("Watch with friends", "Comfort shows", "Halloween"), add titles from their info page, rename and reorder lists, and browse each one in a grid with filters, sorting and shuffle.
- **Watched indicator.** A small eye icon marks what you've seen. Show it always, only on hover, or never.

### Recommendations and stats

- **Recommended for You** is worked out on your own PC from what you actually watch: shared directors, writers and cast count for a lot, genres and decades for a little, and titles you finished or watched recently count more than ones you abandoned. Nothing is sent anywhere.
- **Your stats** page shows your viewing at a glance: favourite genres, most-watched directors, creators and actors, highest-rated directors, decades, films per year, movies vs TV, typical length, the last 12 weeks of activity, and your most-watched titles.
- **Letterboxd import.** Drop in your Letterboxd export (the `.zip` or its CSV files) and your films watched elsewhere, along with your ratings, join your stats, including a half-star rating chart. A film you've logged in both places only counts once.
- **Back up your stats.** Export a profile's watch history and Letterboxd data as one file, and import it again on another PC or after a reinstall.

### Phone remote and other PCs

Off until you turn it on in **Settings → Devices**. Works on your own network, with no account or server.

- **Phone remote.** Scan a code to control playback, volume and subtitles, and to start titles, from your phone's browser.
- **Sync PCs.** Profile pictures, resume points, watched marks, history, lists and profiles stay the same on each PC.
- **Watch from another PC.** Titles on a paired PC show up in your library and stream straight from it while Kudflix is open there.

The first time, your phone's browser warns that the connection isn't private, because your PC makes its own certificate. Check the address matches the one on your PC, then continue.

### Discord Rich Presence

Show your friends what you're watching:

- The title of the movie, episode or YouTube video, with its artwork.
- Three status styles: **Watching** (the default), **Playing**, or a media-style card with a progress bar.
- Turn it off any time in **Settings → Playback → Discord**.

### Make it yours

- **Theme colour** for buttons, highlights and progress bars. Choose a preset or type in any hex code.
- **Wallpaper** behind the interface, with adjustable darkness.
- **Rename the app.** Call it whatever you like; the name shows in the top-left corner.
- **Two app icons** for the window, taskbar and shortcuts, and the option to hide the header logo.
- **Banner order**: random, most recommended, newest added or alphabetical.
- **Interface size** to scale the whole app up or down.
- **Info page buttons** as separate icons or tucked into a ⋯ menu.
- **Update notices** let you know when a new version is out.

---

## Keyboard shortcuts

While a video is playing:

| Key | Action |
| :--- | :--- |
| <kbd>Space</kbd> / <kbd>K</kbd> | Play / pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 10 seconds |
| <kbd>Shift</kbd> + <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 30 seconds |
| <kbd>J</kbd> / <kbd>L</kbd> | Back / forward 10 seconds |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Volume up / down 5% |
| <kbd>M</kbd> | Mute / unmute |
| <kbd>F</kbd> | Toggle full screen |
| <kbd>C</kbd> | Subtitles on / off |
| <kbd>Shift</kbd> + <kbd>N</kbd> | Next episode |
| <kbd>Shift</kbd> + <kbd>P</kbd> | Previous episode |
| <kbd>Esc</kbd> | Leave full screen / close the player |

Elsewhere in the app, <kbd>Esc</kbd> closes whatever window or panel is open.

---

## Your data and privacy

- **No account, no cloud.** Profiles, progress, history, lists, stats and settings are stored on your PC only.
- **Your video files are never uploaded** or modified. Kudflix only reads them.
- **What goes online:**
  - Title names are sent to **TMDB** and **AniList** to look up artwork and details. (Pick **local info only** on a title to stop this for it.)
  - **GitHub** is checked for new versions.
  - **YouTube** is contacted only when you use Watch Online.
  - **Images you add by link** are downloaded once from that link.
  - **Discord** receives what you're watching only if Rich Presence is on and Discord is running.
- **Devices stay on your network.** The phone remote and PC sync are off by default, only accept devices you've paired, and encrypt everything. Anyone holding a paired phone can control Kudflix, so remove phones you no longer use.
- **Your own TMDB key.** Kudflix ships with a shared TMDB key that works out of the box. If you'd rather use your own, add it in **Settings → Advanced → Metadata**.
- **Start over.** **Settings → Advanced → Reset all app data** erases everything Kudflix has stored. Your video files are not touched.

---

## Troubleshooting and FAQ

<details>
<summary><b>A movie or show matched the wrong title.</b></summary>

Open it, choose **Edit**, and enter the right **TMDB ID** (the number in its themoviedb.org address) or **AniList ID**. Adding the year to the file or folder name also helps the automatic match.
</details>

<details>
<summary><b>A whole folder of shows appears as one show.</b></summary>

In **Settings → Library**, tick **Folder of shows** next to that folder. Each folder inside it will then be treated as its own series.
</details>

<details>
<summary><b>New files aren't showing up.</b></summary>

Make sure **Auto-sync** is on in **Settings → Library**, or press **Scan now**. Files still downloading are ignored until they're complete.
</details>

<details>
<summary><b>My external drive is unplugged. Did I lose my progress?</b></summary>

No. Missing folders are marked **Not found** in Settings, and their titles and progress are kept until the drive is back.
</details>

<details>
<summary><b>Discord isn't showing what I'm watching.</b></summary>

The Discord desktop app needs to be running, and **Rich Presence** has to be on in **Settings → Playback → Discord**. In Discord, check that **Share my activity** is enabled under *Activity Privacy*.
</details>

<details>
<summary><b>A film is very quiet.</b></summary>

Try **Volume levelling** in **Settings → Playback**, or push the player volume above 100% (up to 150%).
</details>

<details>
<summary><b>Can I use VLC or another player instead?</b></summary>

Yes. Turn on **Use an external player** in **Settings → Playback** and choose its `.exe`. The library, history and progress buttons all still work.
</details>

<details>
<summary><b>Is there a Mac or Linux version?</b></summary>

Not yet. Kudflix is Windows-only for now.
</details>

---

## Building from source

You'll need [Node.js](https://nodejs.org) 22 or newer and Git, on Windows.

```bash
# Get the code
git clone https://github.com/LeRubix/Rubflix.git
cd Kudflix

# Install dependencies and download the bundled mpv / yt-dlp
npm install
npm run setup-mpv

# Run in development mode (Vite + Electron with hot reload)
npm start

# Build the Windows installer and portable zip
npm run package
```

| Script | What it does |
| :--- | :--- |
| `npm start` | Runs the app in development mode. |
| `npm run setup-mpv` | Downloads mpv and yt-dlp into `electron/bin`. |
| `npm run build` | Type-checks and builds the interface into `dist/`. |
| `npm run package` | Builds the installer and `.zip` with electron-builder. |
| `npm run install:local` | Quick build that copies straight over an existing install, skipping the installer. |
| `npm run lint` | Lints the code with oxlint. |

**Under the hood:** Electron, React, TypeScript, Vite, Tailwind CSS and Framer Motion for the app; mpv for playback; yt-dlp for Watch Online; chokidar for library syncing; TMDB and AniList for metadata.

---

## Contributing

Bug reports, ideas and pull requests are all welcome.

1. Fork the repository.
2. Create a branch: `git checkout -b feature/my-idea`
3. Commit your changes: `git commit -m "Add my idea"`
4. Push the branch: `git push origin feature/my-idea`
5. Open a pull request.

If you've found a bug, an issue with steps to reproduce it (and a screenshot, if it's visual) helps a lot.

---

## Credits

- **Kudflix** was created by [**NekoIsUnavailable**](https://github.com/NekoIsUnavailable).
- **[LeRubix](https://github.com/LeRubix)** ([Rubflix](https://github.com/LeRubix/Rubflix)) built the player, multi-folder library sync and many other features.
- Playback by [**mpv**](https://github.com/mpv-player/mpv) (LGPL-2.1) and online streaming by [**yt-dlp**](https://github.com/yt-dlp/yt-dlp) (Unlicense).
- Metadata and artwork from [**The Movie Database (TMDB)**](https://www.themoviedb.org) and [**AniList**](https://anilist.co). Kudflix uses the TMDB API but is not endorsed or certified by TMDB.

---

<div align="center">

<sub>If you enjoy Kudflix, a star on GitHub helps other people find it!</sub>

</div>
