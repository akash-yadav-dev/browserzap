import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILM } from '@/lib/site';

/** The spoken lines, read from the captions file while the site is built, so the two cannot differ. */
const lines = readFileSync(join(process.cwd(), 'public', FILM.captions), 'utf8')
  .split(/\r?\n/)
  .filter((line) => line && line !== 'WEBVTT' && !/^\d+$/.test(line) && !line.includes('-->'));

/**
 * The launch film, right under the interactive demo. Nothing loads until the visitor presses play (`preload="none"`),
 * so the page stays as light as before. The files are in `public/film/`; the captions are the film's own script.
 */
export function LaunchFilm() {
  return (
    <section id="film" className="wrap scroll-mt-20 pb-20 text-center sm:pb-24" aria-labelledby="film-title">
      <h2 id="film-title" className="display text-[32px] leading-[1.1] sm:text-[42px]">The whole story in {FILM.spoken}</h2>
      <p className="lede mx-auto mt-3 max-w-2xl">One real job, from “just ask” to your approval: submitting a product to a launch directory. With sound and captions.</p>
      <video controls playsInline preload="none" poster={FILM.poster} width={1920} height={1080} aria-label={FILM.name} className="ring-card mt-8 aspect-video h-auto w-full bg-black">
        <source src={FILM.file} type="video/mp4" />
        <track kind="captions" srcLang="en" label="English" src={FILM.captions} />
        <a href={FILM.file}>Watch the film</a>
      </video>
      <details className="mx-auto mt-5 max-w-2xl text-left text-[14px] text-muted">
        <summary className="cursor-pointer text-center">Read the words of the film</summary>
        <p className="mt-3">{lines.join(' ')}</p>
      </details>
    </section>
  );
}
