import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  accepted,
  code,
  customerFor,
  digest,
  download,
  id,
  latest,
  recipientAccess,
  recordUpload,
  replacePackage,
  savePackage,
  status,
  uploadAccess,
  validateFile,
  type Item,
  type Package,
  type Request,
} from "./demo";
import {
  Badge,
  date,
  Dialog,
  ErrorText,
  Heading,
  message,
  useDemo,
} from "./ui";

function CodeGate({
  session,
  english = false,
}: {
  session: string;
  english?: boolean;
}) {
  const { verify } = useDemo();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  return (
    <section className="surface external-card">
      <h2>{english ? "Access verification" : "Erişimi doğrula"}</h2>
      <p>
        {english ? "Demo code" : "Demo kodu"} <strong>{code}</strong>
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() === code) verify(session);
          else
            setError(
              english
                ? "Enter the displayed demo code."
                : "Gösterilen demo kodunu girin.",
            );
        }}
      >
        <label>
          {english ? "Verification code" : "Doğrulama kodu"}
          <input
            inputMode="numeric"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <ErrorText value={error} />
        <button className="primary">{english ? "Verify" : "Doğrula"}</button>
      </form>
    </section>
  );
}

function useAccessClock() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
}

export function Producer() {
  const { token = "" } = useParams();
  const { data, access } = useDemo();
  useAccessClock();
  const request = uploadAccess(data, token);
  const session = "producer:" + token;
  const customer = request && customerFor(data, request);
  const [interrupt, setInterrupt] = useState(false);
  return (
    <main className="external">
      <Link className="external-brand" to={"/uretici/" + token}>
        DosyaHat
      </Link>
      <Heading
        title="Belge yükleme"
        context={
          customer && request
            ? customer.name + " · " + customer.site + " · " + request.period
            : undefined
        }
      />
      {!request ? (
        <p className="surface external-card" role="alert">
          Talep erişimi kapalı. Yeni bağlantı için danışmanınıza ulaşın.
        </p>
      ) : !(access[session] > Date.now()) ? (
        <CodeGate key={session} session={session} />
      ) : (
        <>
          <div className="request-meta surface">
            <div>
              <small>Talep durumu</small>
              <Badge>{status(request)}</Badge>
            </div>
            <div>
              <small>Son tarih</small>
              <strong>{date(request.due)}</strong>
            </div>
            <div>
              <small>Kabul edilen kalem</small>
              <strong>
                {accepted(request)} / {request.items.length}
              </strong>
            </div>
          </div>
          <details className="upload-demo">
            <summary>Demo yükleme senaryosu</summary>
            <label className="check">
              <input
                type="checkbox"
                checked={interrupt}
                onChange={(event) => setInterrupt(event.target.checked)}
              />
              Sonraki yüklemeyi kes
            </label>
          </details>
          <div className="upload-list">
            {request.items.map((item) => (
              <UploadCard
                key={token + item.id}
                item={item}
                token={token}
                takeInterruption={() => {
                  setInterrupt(false);
                  return interrupt;
                }}
              />
            ))}
          </div>
        </>
      )}
    </main>
  );
}

function UploadCard({
  item,
  token,
  takeInterruption,
}: {
  item: Item;
  token: string;
  takeInterruption: () => boolean;
}) {
  const { update, access } = useDemo();
  const [file, setFile] = useState<File>();
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [retry, setRetry] = useState(false);
  const attempt = useRef("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const version = latest(item);
  const busy = progress !== undefined;
  async function upload() {
    if (!file || busy) return;
    setError("");
    setFeedback("");
    setRetry(false);
    try {
      validateFile(file);
      if (!(access["producer:" + token] > Date.now()))
        throw Error("Doğrulama oturumu sona erdi.");
      const interrupted = takeInterruption();
      for (const value of [0, 25, 50, 75, 100]) {
        if (!live.current) return;
        setProgress(value);
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (interrupted && value === 50)
          throw Error("Demo aktarımı kesildi. Aynı dosyayla tekrar deneyin.");
      }
      const hash = await digest(file);
      if (!live.current) return;
      if (!(access["producer:" + token] > Date.now()))
        throw Error("Doğrulama oturumu sona erdi.");
      const changed = update((demo) =>
        recordUpload(demo, token, item.id, file, hash, attempt.current),
      );
      setFeedback(
        changed
          ? "Yeni sürüm kaydedildi ve incelemeye gönderildi."
          : "Bu içerik zaten kayıtlı. Durum korunuyor.",
      );
    } catch (error) {
      if (live.current) {
        setRetry(true);
        setError(message(error));
      }
    } finally {
      if (live.current) setProgress(undefined);
    }
  }
  return (
    <section className="surface upload-card">
      <div className="version-title">
        <h2>{item.name}</h2>
        <Badge>{version?.status ?? "Bekliyor"}</Badge>
      </div>
      <p className="muted">
        {item.scope}
        {version && " · v" + item.versions.length + " · " + version.name}
      </p>
      {version?.reason && (
        <p className="notice">
          <strong>Revizyon gerekçesi</strong>
          <br />
          {version.reason}
        </p>
      )}
      <label>
        Dosya seçin <small>PDF, XLSX, CSV · En fazla 25 MB</small>
        <input
          disabled={busy}
          type="file"
          accept=".pdf,.xlsx,.csv"
          onChange={(event) => {
            const next = event.target.files?.[0];
            setFile(next);
            setError("");
            setFeedback("");
            setRetry(false);
            attempt.current = id();
            if (next) {
              try {
                validateFile(next);
              } catch (error) {
                setFile(undefined);
                setError(message(error));
              }
            }
          }}
        />
      </label>
      <ErrorText value={error} />
      <div role="status">
        {busy ? (
          <>
            <span>
              {progress === 100
                ? "Dosya doğrulanıyor"
                : "Aktarılıyor · %" + progress}
            </span>
            <progress aria-label="Dosya aktarımı" value={progress} max={100} />
          </>
        ) : (
          feedback
        )}
      </div>
      <button
        className="primary"
        disabled={!file || busy}
        onClick={() => void upload()}
      >
        {retry ? "Tekrar dene" : version ? "Yeni sürüm yükle" : "Dosyayı yükle"}
      </button>
    </section>
  );
}

export function Packages() {
  const { data, update } = useDemo();
  const [params, setParams] = useSearchParams();
  const [revoking, setRevoking] = useState<Package>();
  const draft = data.packages.find(
    (entry) => entry.id === params.get("taslak") && !entry.published,
  );
  const completed = data.requests.filter(
    (entry) =>
      status(entry) === "Tamamlandı" && customerFor(data, entry)?.active,
  );
  const request = data.requests.find(
    (entry) => entry.id === (draft?.request ?? params.get("talep")),
  );
  return (
    <>
      <Heading title="Teslim paketleri" context="Belgeler" />
      {request && (draft || completed.includes(request)) ? (
        <PackageEditor
          key={draft?.id ?? request.id}
          request={request}
          draft={draft}
          close={() => setParams({})}
          onSave={(packet) => setParams({ taslak: packet.id })}
        />
      ) : (
        <section className="surface external-card">
          <h2>Yeni paket</h2>
          {completed.length ? (
            <label>
              Tamamlandı talep
              <select
                value=""
                onChange={(event) => setParams({ talep: event.target.value })}
              >
                <option value="">Talep seçin</option>
                {completed.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {customerFor(data, entry)?.name} · {entry.period} ·{" "}
                    {date(entry.due)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">
              Paket oluşturmak için aktif bir müşterinin tüm belge kalemlerini
              kabul edin.
            </p>
          )}
        </section>
      )}
      <section className="surface package-list">
        <h2>Paket geçmişi</h2>
        {!data.packages.length && (
          <p className="empty">Henüz teslim paketi yok.</p>
        )}
        {data.packages.map((packet) => (
          <article className="version" key={packet.id}>
            <div className="version-title">
              <strong>{packet.title}</strong>
              <Badge>
                {!packet.published
                  ? "Taslak"
                  : recipientAccess(data, packet.id)
                    ? "Yayımlandı"
                    : "Paylaşım kapalı"}
              </Badge>
            </div>
            <p className="muted">
              {packet.language === "en" ? "İngilizce" : "Türkçe"} ·{" "}
              {packet.selections.length} belge
            </p>
            {packet.published ? (
              <>
                <ul>
                  {packet.published.files.map((file) => (
                    <li key={file.version.id}>
                      {file.label} · {file.version.name}
                    </li>
                  ))}
                </ul>
                <div className="actions">
                  <Link className="button" to={"/alici/" + packet.id}>
                    Demo alıcı bağlantısı ↗
                  </Link>
                  {recipientAccess(data, packet.id) && (
                    <button onClick={() => setRevoking(packet)}>
                      Paylaşımı iptal et
                    </button>
                  )}
                </div>
              </>
            ) : (
              <button onClick={() => setParams({ taslak: packet.id })}>
                Taslağı düzenle
              </button>
            )}
          </article>
        ))}
      </section>
      {revoking && (
        <Dialog title="Paylaşımı iptal et" close={() => setRevoking(undefined)}>
          <p>Alıcı paketi yeniden açamaz ve yeni indirme başlatamaz.</p>
          <button
            className="primary"
            onClick={() => {
              const published = revoking.published;
              if (published)
                update((demo) =>
                  replacePackage(demo, {
                    ...revoking,
                    published: { ...published, revoked: true },
                  }),
                );
              setRevoking(undefined);
            }}
          >
            İptali onayla
          </button>
        </Dialog>
      )}
    </>
  );
}

function PackageEditor({
  request,
  draft,
  close,
  onSave,
}: {
  request: Request;
  draft?: Package;
  close: () => void;
  onSave: (packet: Package) => void;
}) {
  const { data, update } = useDemo();
  const [packet, setPacket] = useState<Package>(
    () =>
      draft ?? {
        id: id(),
        request: request.id,
        title: "",
        language: "en",
        email: "",
        selections: [],
      },
  );
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  function save(publish: boolean) {
    setFeedback("");
    setError("");
    try {
      update((demo) => savePackage(demo, packet, publish));
      if (publish) close();
      else {
        setFeedback("Paket taslağı kaydedildi.");
        onSave(packet);
      }
    } catch (error) {
      setError(message(error));
    }
  }
  return (
    <section className="surface external-card package-editor">
      <div className="version-title">
        <h2>{draft ? "Paket taslağı" : "Yeni paket"}</h2>
        <button onClick={close}>Kapat</button>
      </div>
      <p className="muted">
        {customerFor(data, request)?.name} · {request.period}{" "}
        <Badge>{status(request)}</Badge>
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save(true);
        }}
      >
        <div className="field-row">
          <label>
            Paket dili
            <select
              value={packet.language}
              onChange={(event) =>
                setPacket({
                  ...packet,
                  language: event.target.value === "en" ? "en" : "tr",
                })
              }
            >
              <option value="en">İngilizce</option>
              <option value="tr">Türkçe</option>
            </select>
          </label>
          <label>
            {packet.language === "en"
              ? "İngilizce paket başlığı"
              : "Paket başlığı"}
            <input
              value={packet.title}
              onChange={(event) =>
                setPacket({ ...packet, title: event.target.value })
              }
            />
          </label>
          <label>
            Alıcı e-postası
            <input
              type="email"
              value={packet.email}
              onChange={(event) =>
                setPacket({ ...packet, email: event.target.value })
              }
            />
          </label>
        </div>
        <fieldset>
          <legend>Paylaşılacak belgeler</legend>
          {request.items.map((item) => {
            const version = latest(item);
            const chosen = packet.selections.find(
              (selection) => selection.item === item.id,
            );
            const stale = chosen && chosen.version !== version?.id;
            return (
              <div className="package-option" key={item.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!chosen}
                    disabled={!chosen && version?.status !== "Kabul edildi"}
                    onChange={(event) => {
                      const selections = packet.selections.filter(
                        (selection) => selection.item !== item.id,
                      );
                      if (event.target.checked && version)
                        selections.push({
                          item: item.id,
                          version: version.id,
                          label: "",
                        });
                      setPacket({ ...packet, selections });
                    }}
                  />
                  {item.name}{" "}
                  <small>
                    {!!version && "v" + item.versions.length + " · "}
                    {version?.status ?? "Bekliyor"}
                  </small>
                </label>
                {stale && (
                  <div className="notice">
                    Seçilen sürüm güncel değil.{" "}
                    {version?.status === "Kabul edildi" && (
                      <button
                        type="button"
                        onClick={() =>
                          setPacket({
                            ...packet,
                            selections: packet.selections.map((selection) =>
                              selection.item === item.id
                                ? { ...selection, version: version.id }
                                : selection,
                            ),
                          })
                        }
                      >
                        Güncel sürümü seç
                      </button>
                    )}
                  </div>
                )}
                {chosen && packet.language === "en" && (
                  <label>
                    İngilizce görünen ad · {item.name}
                    <input
                      value={chosen.label}
                      onChange={(event) =>
                        setPacket({
                          ...packet,
                          selections: packet.selections.map((selection) =>
                            selection.item === item.id
                              ? { ...selection, label: event.target.value }
                              : selection,
                          ),
                        })
                      }
                    />
                  </label>
                )}
              </div>
            );
          })}
        </fieldset>
        <ErrorText value={error} />
        <p role="status">{feedback}</p>
        <div className="actions">
          <button type="button" onClick={() => save(false)}>
            Taslağı kaydet
          </button>
          <button className="primary">Paketi yayımla</button>
        </div>
      </form>
    </section>
  );
}

export function Recipient() {
  const { token = "" } = useParams();
  const { data, access } = useDemo();
  const [error, setError] = useState("");
  useAccessClock();
  const packet = recipientAccess(data, token);
  const session = "recipient:" + token;
  const en = packet?.language === "en";
  const published = packet?.published;
  const verified = access[session] > Date.now();
  return (
    <main className="external" lang={en ? "en" : "tr"}>
      <Link className="external-brand" to={"/alici/" + token}>
        DosyaHat
      </Link>
      <Heading
        title={
          verified && packet
            ? packet.title
            : en
              ? "Delivery package"
              : "Teslim paketi"
        }
      />
      {!published ? (
        <p role="alert" className="surface external-card">
          Paket erişimi kapalı.
        </p>
      ) : !verified ? (
        <CodeGate key={session} session={session} english={en} />
      ) : (
        <section className="surface external-card">
          <dl className="package-meta">
            <div>
              <dt>{en ? "Customer" : "Müşteri"}</dt>
              <dd>{published.customer}</dd>
            </div>
            <div>
              <dt>{en ? "Facility" : "Tesis"}</dt>
              <dd>{published.site}</dd>
            </div>
            <div>
              <dt>{en ? "Reporting period" : "Raporlama dönemi"}</dt>
              <dd>{published.period}</dd>
            </div>
          </dl>
          <h2>{en ? "Shared files" : "Paylaşılan dosyalar"}</h2>
          {published.files.map((file) => (
            <article className="version recipient-file" key={file.version.id}>
              <div>
                <strong>{file.label}</strong>
                <small>{file.version.name}</small>
              </div>
              <button
                onClick={() => {
                  if (
                    !recipientAccess(data, token) ||
                    !(access[session] > Date.now())
                  ) {
                    setError(
                      en
                        ? "Package access is closed."
                        : "Paket erişimi kapalı.",
                    );
                    return;
                  }
                  download(file.version);
                }}
              >
                {en ? "Download" : "İndir"}
              </button>
            </article>
          ))}
          <ErrorText value={error} />
        </section>
      )}
    </main>
  );
}
