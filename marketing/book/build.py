"""Soft music-box/ukulele loop + page-turn videos for the CloudIVR picture book."""
import json, subprocess, sys, wave
import numpy as np

ROOT = '/app/marketing/book'
SR = 44100
PAGE, COVER, FADE = 6.5, 5.0, 0.7


def pluck(freq, dur, rng, bright=0.996):
    n = int(SR * dur)
    period = max(2, int(SR / freq))
    buf = rng.uniform(-1, 1, period)
    out = np.empty(n)
    for i in range(n):
        out[i] = buf[i % period]
        buf[i % period] = bright * 0.5 * (buf[i % period] + buf[(i + 1) % period])
    return out * np.exp(-np.linspace(0, 3.2, n))


def music(seconds):
    rng = np.random.default_rng(7)
    bpm = 96
    beat = 60 / bpm
    note = lambda m: 440 * 2 ** ((m - 69) / 12)
    chords = [[60, 64, 67], [67, 71, 74], [69, 72, 76], [65, 69, 72]]  # C G Am F
    melody = [76, 74, 72, 74, 76, 76, 76, None, 74, 74, 74, None, 76, 79, 79, None,
              76, 74, 72, 74, 76, 76, 76, 76, 74, 74, 76, 74, 72, None, None, None]
    total = np.zeros(int(SR * (seconds + 3)))
    bar = 4 * beat
    cache = {}
    def tone(m, d, gain, bright=0.996):
        k = (m, d, bright)
        if k not in cache:
            cache[k] = pluck(note(m), d, rng, bright)
        return cache[k] * gain
    t, step = 0.0, 0
    while t < seconds:
        ch = chords[int(t / bar) % 4]
        for b in range(4):  # arpeggio, one note per half beat
            for h in range(2):
                m = ch[(b * 2 + h) % 3] - 12
                s = int((t + (b + h / 2) * beat) * SR)
                x = tone(m, 1.6, 0.18)
                total[s:s + len(x)] += x[:len(total) - s]
        for q in range(8):  # melody in eighths, music-box bright
            m = melody[step % len(melody)]; step += 1
            if m is None:
                continue
            s = int((t + q * beat / 2) * SR)
            x = tone(m + 12, 1.2, 0.12, 0.998)
            total[s:s + len(x)] += x[:len(total) - s]
        t += bar
    total = total[:int(SR * seconds)]
    fade = int(SR * 2.5)
    total[:fade] *= np.linspace(0, 1, fade)
    total[-fade:] *= np.linspace(1, 0, fade)
    total = total / (np.abs(total).max() + 1e-9) * 0.55
    return (total * 32767).astype(np.int16)


def save_wav(path, data):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(data.tobytes())


def video(frames, out):
    durs = [COVER if ('cover' in f or 'outro' in f) else PAGE for f in frames]
    total = sum(durs) - FADE * (len(frames) - 1)
    wav = out.replace('.mp4', '.wav')
    save_wav(wav, music(total))
    args = ['ffmpeg', '-y', '-loglevel', 'error']
    for f, d in zip(frames, durs):
        args += ['-loop', '1', '-t', str(d), '-i', f]
    args += ['-i', wav]
    parts = []
    for i, d in enumerate(durs):
        n = int(d * 30)
        # Gentle push-in so each page feels alive.
        parts.append(f"[{i}:v]scale=1188:2112,zoompan=z='min(1+0.0006*on,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={n}:s=1080x1920:fps=30,setsar=1,format=yuv420p[v{i}]")
    last, off = 'v0', 0.0
    for i in range(1, len(durs)):
        off += durs[i - 1] - FADE
        parts.append(f"[{last}][v{i}]xfade=transition=slideleft:duration={FADE}:offset={off:.2f}[x{i}]")
        last = f'x{i}'
    args += ['-filter_complex', ';'.join(parts), '-map', f'[{last}]', '-map', f'{len(durs)}:a',
             '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-r', '30',
             '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', out]
    subprocess.run(args, check=True)
    subprocess.run(['rm', '-f', wav])
    print('made', out, round(total, 1), 's', flush=True)


def main():
    data = json.load(open(f'{ROOT}/pages.json'))
    pages = data['pages']
    only = sys.argv[1:] or ['full', 'series']
    for lang in ('en', 'fr'):
        f = lambda i, p: f'{ROOT}/out/{lang}_{i:02d}_{p["id"]}.png'
        if 'full' in only:
            video([f(i, p) for i, p in enumerate(pages)], f'{ROOT}/video/cloudivr_book_{lang}.mp4')
        if 'series' in only:
            outro = f(len(pages) - 1, pages[-1])
            for ep in data['series']:
                body = [f(i, p) for i, p in enumerate(pages) if str(p['ep']) == ep]
                video([f'{ROOT}/out/{lang}_ep{ep}_cover.png', *body, outro], f'{ROOT}/video/cloudivr_book_{lang}_part{ep}.mp4')


if __name__ == '__main__':
    main()
