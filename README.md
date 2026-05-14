# Taxi Meter

A GPS-based taxi meter PWA. Tracks distance with your phone's GPS, calculates fare,
and generates a PDF receipt you can share via text, email, KakaoTalk, AirDrop, etc.

## Features

- Live distance tracking (miles or kilometers, switchable)
- Configurable base fare and per-mile / per-km rate
- "Cups of coffee" equivalent
- Trip summary with start / end timestamps
- PDF receipt with auto-generated filename
- Web Share API integration — sends the PDF through your phone's native share sheet
- Wake Lock keeps the screen on while tracking
- LocalStorage backup — survives accidental refresh
- Works offline after first load (PWA / service worker)

## Usage

Open the hosted URL on your phone, then:

1. Tap **START** and allow location access.
2. The meter counts distance + fare in real time.
3. Tap **STOP** to see the trip summary.
4. Tap **Send receipt** to share the PDF.

Tap the ⚙ icon to change unit, base fare, per-mile/km rate, or coffee price.

## Test mode

Append `?simulate=1` to the URL to inject fake GPS movement.
Useful for testing the meter without actually driving.

## Background tracking limits

This is a **PWA**, not a native app. The browser stops the GPS when:

- The screen is locked
- You switch to another app for a while

To keep tracking, leave the app open and foregrounded. Wake Lock keeps the
screen on automatically while a trip is running.

For real background tracking, the app needs to be wrapped as a native app
(Capacitor, Expo, etc.).

## Tech

- Vanilla HTML / CSS / JS — no framework, no build step
- [jsPDF](https://github.com/parallax/jsPDF) (CDN) for receipt generation
- Geolocation API, Wake Lock API, Web Share API
- Service worker for offline caching
