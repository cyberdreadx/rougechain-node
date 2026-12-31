import netrunCover from "./netrun.webp?inline";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { useRouteSeo } from "./common";
import cover from "./haven-ridge.jpg?inline";
import "./arcade.css";

const games = [
  { id: "haven-ridge", name: "Haven Ridge", src: "https://haven-ridge-sim-847.eharouge.chatgpt.site/" },
  { id: "netrun", name: "NETRUN", src: "https://cyberdreadx.dev/?open=netrun" },
] as const;

function Player({ game, exit }: { game: typeof games[number]; exit: () => void }) {
  const { t } = useTranslation("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const el = dialog.current!;
    if (el.showModal) el.showModal();
    else el.open = true;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      el.close?.();
      document.body.style.overflow = previous;
    };
  }, []);

  return (
    <dialog ref={dialog} className="rc-player" aria-label={game.name}
      onCancel={(event) => { event.preventDefault(); exit(); }}>
      <div>
        <button type="button" onClick={exit}><span aria-hidden="true">← </span>{t("arcadePlayer.back")}</button>
        <strong>{game.name}</strong>
        {loading && <span role="status">{t("arcadePlayer.loading")}</span>}
      </div>
      <iframe title={game.name} src={game.src} allowFullScreen
        sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-popups"
        referrerPolicy="no-referrer" onLoad={() => setLoading(false)} />
    </dialog>
  );
}

export default function Arcade() {
  const { t } = useTranslation("common");
  const [params, setParams] = useSearchParams();
  const selected = games.find(game => game.id === params.get("game"));
  const [info, setInfo] = useState<string>();
  const title = t("apps.arcade.name");
  useRouteSeo({ title: `RougeChain ${title} | Haven Ridge & NETRUN`, description: t("apps.arcade.description") });

  function select(id?: string) {
    const next = new URLSearchParams(params);
    if (id) next.set("game", id);
    else next.delete("game");
    setParams(next, { replace: !id, preventScrollReset: true });
  }

  return (
    <main id="main" className="app-main rc-lobby">
      <div className="container rc-arcade">
        <h1>
          <span>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 6h6c4-1 5 1 6 6l1 5c0 3-3 3-5 0l-1-1H8l-1 1c-2 3-5 3-5 0l1-5c1-5 2-7 6-6Z" />
              <path d="M6 11h5M8.5 8.5v5M14 12h2M16.5 10h2" />
            </svg>
            RougeChain
          </span>
          <b>{title}</b>
        </h1>
        <div className="rc-shelf">
          {games.map(game => {
            const ridge = game.id === "haven-ridge";
            const expanded = info === game.id;
            return (
              <article key={game.id} aria-labelledby={game.id + "-title"}>
                <div className="rc-poster">
                  <Poster src={ridge ? cover : netrunCover} />
                  <span>{ridge ? t("havenRidge.genre") : t("netrun.genre")}</span>
                  <h2 id={game.id + "-title"}>{game.name}</h2>
                </div>
                <div className="rc-details">
                  <strong>
                    <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
                      <path d={ridge ? "M5 18V3h11l-2 4 2 4H5" : "M10 1 3 12h6l-1 7 9-11h-7z"} />
                    </svg>
                    {ridge ? t("havenRidge.mode") : t("netrun.mode")}
                  </strong>
                  <p>{ridge ? t("havenRidge.blurb") : t("netrun.blurb")}</p>
                  <div className="rc-actions">
                    <button type="button" onClick={() => select(game.id)}>
                      <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3 2q0-1.6 1.5-.8l10 6q1.2.8 0 1.6l-10 6Q3 15.6 3 14Z" /></svg>
                      {ridge ? t("havenRidge.play") : t("netrun.play")}
                    </button>
                    <button type="button" aria-expanded={expanded} aria-controls={game.id + "-info"}
                      aria-label={t("arcadePlayer.info") + " · " + game.name} title={t("arcadePlayer.info")}
                      onClick={() => setInfo(expanded ? undefined : game.id)}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7v2" />
                      </svg>
                    </button>
                  </div>
                </div>
                <small hidden={!expanded} id={game.id + "-info"}>
                  {ridge ? t("havenRidge.save") + " " + t("havenRidge.radio") : t("netrun.live")}
                </small>
              </article>
            );
          })}
        </div>
        {selected && <Player key={selected.id} game={selected} exit={() => select()} />}
      </div>
    </main>
  );
}

function Poster({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : <img src={src} width="960" height="540" alt="" onError={() => setFailed(true)} />;
}
