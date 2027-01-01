# Local Tube

> ⚠️ **AI Slop Warning:** This project is AI generated (Claude Sonnet 5.6)

A very ahh AI-generated project that lets you download YouTube videos using the yt-dlp library to store them on your PC.

What makes this project special is that it searches for topics or your favorite channels and downloads the videos on its own (if you keep your PC running), and it can be accessed by anyone on the local network.

> **Keep In Mind:** This project is only meant to run on private networks with the people you trust and a configured firewall, since it has no way to protect its settings.

# Features:

* ### Search videos manually and automatically
* ### Stores comments, likes amount, and description of videos
* ### Lets you create your own playlist
* ### Lets you add YouTube cookies to download videos without errors
* ### Download videos to the path you like

# Screenshots

![Search Results](screenshots/Screenshot%202027-01-02%20001921.png)
![Library View](screenshots/Screenshot%202027-01-02%20001945.png)
![Settings](screenshots/Screenshot%202027-01-02%20001958.png)

# Installation

Install Node 18+, ffmpeg, and yt-dlp (`pip install -U yt-dlp`; on Windows use `py -m pip install -U yt-dlp`). 

on beloved Windows, Local Tube runs yt-dlp via `py -m yt_dlp`, so its Scripts folder does not require to be on `PATH`

before running the project , create a .env file and set your port and host , below is a example .env configuration

```
# Port for the web page
PORT=8787

# 127.0.0.1 = localhost only
# 0.0.0.0 = other devices on network can access
HOST=0.0.0.0

# Only if you use a yt-dlp.exe instead of "py -m yt_dlp"
# YTDLP=C:\tools\yt-dlp.exe
```

From the project folder, run `npm install` and then `npm start` or `node server.js` to start the server






## A little warning
Downloading Video may violate YouTube's Terms of Service; you are the one responsible for how you use it


