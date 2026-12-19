<!-- PROJECT LOGO -->

<br />
<div align="center">
  <a href="https://github.com/skylakekung/Youtube-Music-Electron">
    <img src="https://github.com/skylakekung/Youtube-Music-Electron/blob/main/incs.png" alt="Logo" width="256" height="256">
  </a>

  <h3 align="center">YouTube Music Electron</h3>

  <p align="center">
    A lightweight desktop client for YouTube Music built with Electron.
    <br />
    <br />
    <a href="https://github.com/skylakekung/Youtube-Music-Electron/issues/new?labels=bug&template=bug-report---.md">Report Bug</a>
    ·
    <a href="https://github.com/skylakekung/Youtube-Music-Electron/issues/new?labels=enhancement&template=feature-request---.md">Request Feature</a>
  </p>
</div>

---

> [!IMPORTANT]
> ⚠️ **Disclaimer**
>
> **No Affiliation**
> This project is not affiliated with, authorized by, endorsed by, or officially connected with Google LLC or YouTube.
> It is an independent, unofficial desktop client developed by volunteers.
>
> **Trademarks**
> "Google" and "YouTube Music" are trademarks of their respective owners.
> They are used for identification purposes only.
>
> **Limitation of Liability**
> This software is provided "AS IS", without warranty of any kind.
> You use it at your own risk.

---

## About The Project

<p align="center">
  <img src="https://github.com/skylakekung/Youtube-Music-Electron/blob/main/preview1.jpeg" width="45%">
  <img src="https://github.com/skylakekung/Youtube-Music-Electron/blob/main/preview2.jpeg" width="45%">
</p>

This project is inspired by [Pear Desktop](https://github.com/pear-devs/pear-desktop), but built from scratch as a personal implementation of a YouTube Music desktop experience.

### Notes

* Built using Electron and JavaScript, with assistance from AI tools(chatGPT, Gemini, and Claude) because I don't know shit how to code JS🤷‍♂️ (Atleast I know what they do.)
* Tested on macOS, Windows, and Linux (basic functionality confirmed).
* Contributions and improvements are welcome.

### Known Limitations

* Account switching currently requires clearing application data.
* UI effects (transparency / vibrancy) are experimental and may change.
* Some features and behaviors may be inconsistent across platforms.

### To do list
* <s>Fix some quirks with the current build on macOS.</s>

* <s>Add Linux and windows support for the blur effect.</s>

* Resolve corners not being rounded on Linux.
  
### Extensions

* Unpacked extensions can be added to the application's user data folder, under `extensions/<extension-name>/manifest.json`. The Extensions menu lets you enable them and open supported popup and options pages.

  ```
  <user-data>/extensions/<extension-name>/manifest.json
  ```
* Electron supports a limited subset of Chrome extension APIs. MV3 extensions may load but can fail if they require APIs Electron does not implement. Electron does not promise compatibility with arbitrary Chrome Web Store extensions.
* Full uBlock Origin is a Manifest V2 extension. Electron's Chromium build and extension API coverage determine whether it works; this app cannot guarantee support by upgrading Electron alone. uBlock Origin Lite is a separate MV3 extension with different capabilities.
* Recommended plugin (not included):
  ThemeSong for YouTube Music™ (Enhancer)

### Synced lyrics

* The Lyrics tab on the player page shows timed lyrics that follow the song. Click a line to jump to it.
* Turn it off or change the effect, blur, glow, font, colour, size, alignment and timing from the **Lyrics** menu.
* Lyrics come from [LRCLIB](https://lrclib.net). While the Lyrics tab is open, the song's title and artist are sent there to look them up.

### Font

* Use any font installed on your computer across the whole app from **View > Font**. Lyrics follow it unless you pick another font in the **Lyrics** menu.

### Hiding sections

* Hide a home page section with the button next to its arrows, and bring it back from the **Sections** menu.

### Linux display servers

On Linux, Electron selects its native Wayland backend when launched in a Wayland session and uses X11 in an X11 session. Transparent window rendering depends on compositor support. KDE's X11-specific blur property injection has been removed so the app no longer requires an X11 library and can run directly under Wayland.

---

## Getting Started

### Prerequisites

* Node.js (recommended latest LTS)
* npm

Install npm (if needed):

```sh
npm install -g npm
```

---

### Installation

1. Clone the repository:

   ```sh
   git clone https://github.com/skylakekung/Youtube-Music-Electron
   cd Youtube-Music-Electron
   ```

2. Install dependencies:

   ```sh
   npm install
   ```

3. Test run the application:

   ```sh
   npm run run
   ```

4. Build the application:

   ```sh
   npm run build
   ```

---

## Contributing

Contributions are welcome and appreciated.

If you would like to improve this project:

1. Fork the repository
2. Create a new branch (`feature/your-feature`)
3. Commit your changes
4. Push to your branch
5. Open a pull request

You can also open an issue for bugs or feature requests.

---

## License

No license is currently applied.
Go nuts, do whatever you want.
