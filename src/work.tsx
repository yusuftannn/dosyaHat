import { useState, type FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  accepted,
  customerFor,
  download,
  expires,
  id,
  latest,
  limit,
  overdue,
  replaceRequest,
  review,
  setCustomer,
  status,
  templates,
  type Customer,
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

export function Portfolio() {
  const { data, update } = useDemo();
  const [form, setForm] = useState(false);
  const [archive, setArchive] = useState<Customer>();
  const [error, setError] = useState("");
  const active = data.customers.filter((entry) => entry.active).length;
  function change(customer: Customer) {
    setError("");
    try {
      update((demo) => setCustomer(demo, customer));
      setForm(false);
      setArchive(undefined);
    } catch (error) {
      setError(message(error));
    }
  }
  return (
    <>
      <Heading title="Müşteri portföyü" context="Çalışma alanı">
        <button
          className="primary"
          onClick={() => {
            setError("");
            setForm(true);
          }}
        >
          + Yeni müşteri
        </button>
      </Heading>
      <section className="plan surface">
        <div>
          <small>Abonelik planı</small>
          <strong>Pilot</strong>
        </div>
        <div>
          <small>Aktif üretici müşteri</small>
          <strong>
            {active} / {limit}
          </strong>
        </div>
        {active >= limit && <p>Aktif müşteri limiti dolu.</p>}
      </section>
      {!(form || archive) && <ErrorText value={error} />}
      <div className="surface table-wrap">
        <table>
          <thead>
            <tr>
              <th>Müşteri</th>
              <th>Tesis</th>
              <th>Durum</th>
              <th>İşlem</th>
            </tr>
          </thead>
          <tbody>
            {data.customers.map((customer) => (
              <tr key={customer.id}>
                <td data-label="Müşteri">
                  <Link to={"/talepler?musteri=" + customer.id}>
                    {customer.name}
                  </Link>
                </td>
                <td data-label="Tesis">{customer.site}</td>
                <td data-label="Durum">
                  <Badge>{customer.active ? "Aktif" : "Arşivde"}</Badge>
                </td>
                <td data-label="İşlem">
                  <button
                    onClick={() =>
                      customer.active
                        ? (setError(""), setArchive(customer))
                        : change({ ...customer, active: true })
                    }
                  >
                    {customer.active ? "Arşivle" : "Etkinleştir"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {form && (
        <Dialog title="Yeni müşteri" close={() => setForm(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              const name = String(values.get("name")).trim();
              const site = String(values.get("site")).trim();
              if (!name || !site) {
                setError("Müşteri ve tesis adını girin.");
                return;
              }
              change({ id: id(), name, site, active: true });
            }}
          >
            <label>
              Müşteri adı
              <input name="name" required />
            </label>
            <label>
              Tesis adı
              <input name="site" required />
            </label>
            <ErrorText value={error} />
            <button className="primary">Müşteri oluştur</button>
          </form>
        </Dialog>
      )}
      {archive && (
        <Dialog title="Müşteriyi arşivle" close={() => setArchive(undefined)}>
          <p>
            {archive.name} için üretici ve paket bağlantıları kapanacak.
            Müşteriyi yeniden etkinleştirmek bu bağlantıları açmaz.
          </p>
          <ErrorText value={error} />
          <button
            className="primary"
            onClick={() => change({ ...archive, active: false })}
          >
            Arşivlemeyi onayla
          </button>
        </Dialog>
      )}
    </>
  );
}

export function RequestList() {
  const { data, update } = useDemo();
  const [query, setQuery] = useSearchParams();
  const [form, setForm] = useState(false);
  const [mobileFilters, setMobileFilters] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const [customerId, setCustomerId] = useState("");
  const customer = data.customers.find(
    (entry) => entry.id === customerId && entry.active,
  );
  const periods = [
    ...new Set(["2026", ...data.requests.map((entry) => entry.period)]),
  ];
  const matching = data.requests.filter(
    (entry) =>
      (!query.get("musteri") || query.get("musteri") === entry.customer) &&
      (!query.get("donem") || query.get("donem") === entry.period),
  );
  const selectedStatus = query.get("durum") || "";
  const rows = matching.filter(entry => !selectedStatus || selectedStatus === status(entry));
  function filter(key: string, value: string) {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value);
    else next.delete(key);
    setQuery(next);
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const items = templates
      .filter((item) => values.has(item.id))
      .map((item) => ({ ...item, versions: [] }));
    if (!customer || !items.length) {
      setError("Aktif müşteri ve en az bir belge kalemi seçin.");
      return;
    }
    const request: Request = {
      id: id(),
      customer: customer.id,
      period: String(values.get("period")),
      due: String(values.get("due")),
      open: false,
      items,
    };
    update((demo) => ({ ...demo, requests: [...demo.requests, request] }));
    navigate("/talepler/" + request.id);
  }
  return (
    <>
      <Heading title="Talepler" context="Belge takibi">
        <button
          className="primary"
          onClick={() => {
            setCustomerId("");
            setError("");
            setForm(true);
          }}
        >
          + Yeni talep
        </button>
      </Heading>
      <div className="surface table-wrap">
        <div className="table-title">
          <h2>Talep listesi <span className="result-count" aria-live="polite">{rows.length}</span></h2>
          <button
            className="mobile-filter"
            aria-expanded={mobileFilters}
            onClick={() => setMobileFilters(!mobileFilters)}
          >
            Filtreler{query.size ? " (" + query.size + ")" : ""}
          </button>
        </div>
        <div className={"filters " + (mobileFilters ? "shown" : "")}>
          <label>
            Müşteri
            <select
              value={query.get("musteri") || ""}
              onChange={(event) => filter("musteri", event.target.value)}
            >
              <option value="">Tüm müşteriler</option>
              {data.customers.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>

          <label>
            Dönem
            <select
              value={query.get("donem") || ""}
              onChange={(event) => filter("donem", event.target.value)}
            >
              <option value="">Tüm dönemler</option>
              {periods.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="status-options" role="group" aria-label="Talep durumu">
          {["", "Açık", "Taslak", "Tamamlandı"].map(value => (
            <button key={value} aria-pressed={selectedStatus === value} onClick={() => filter("durum", value)}>
              {value || "Tümü"}
              <span>{value ? matching.filter(entry => status(entry) === value).length : matching.length}</span>
            </button>
          ))}
          {query.size > 0 && <button className="text-button" onClick={() => setQuery({})}>Filtreleri temizle</button>}
        </div>
        {rows.length ? (
          <table className="request-table">
            <thead>
              <tr>
                <th>Müşteri / Tesis</th>
                <th>Dönem</th>
                <th>Son tarih</th>
                <th>Durum</th>
                <th>Kabul edilen</th>
                <th aria-label="Talep detayı" />
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => (
                <tr key={entry.id}>
                  <td className="request-identity" data-label="Müşteri / Tesis">
                    <Link to={"/talepler/" + entry.id}>
                      {customerFor(data, entry)?.name}
                    </Link>
                    <small>{customerFor(data, entry)?.site} tesisi</small>
                  </td>
                  <td data-label="Dönem">{entry.period}</td>
                  <td data-label="Son tarih">{date(entry.due)}</td>
                  <td className="request-state" data-label="Durum">
                    <div className="badges">
                      <Badge>{status(entry)}</Badge>
                      {overdue(entry) && <Badge>Gecikti</Badge>}
                    </div>
                  </td>
                  <td data-label="Kabul edilen">
                    {accepted(entry)} / {entry.items.length}
                    <progress aria-label="Kabul edilen belgeler" max={entry.items.length} value={accepted(entry)} />
                  </td>
                  <td className="request-row-action">
                    <Link className="button" to={"/talepler/" + entry.id}>
                      Talebi aç
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="empty">
            {query.size ? "Bu filtrelere uyan talep yok." : "Henüz talep yok."}
          </p>
        )}
      </div>
      {form && (
        <Dialog title="Yeni talep" close={() => setForm(false)}>
          <form onSubmit={create}>
            <label>
              Müşteri
              <select
                value={customerId}
                onChange={(event) => setCustomerId(event.target.value)}
                required
              >
                <option value="">Müşteri seçin</option>
                {data.customers
                  .filter((entry) => entry.active)
                  .map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Tesis
              <select name="site" key={customerId} required>
                <option value="">Tesis seçin</option>
                {customer && <option>{customer.site}</option>}
              </select>
            </label>
            <div className="field-row">
              <label>
                Dönem
                <select name="period">
                  {periods.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                Son tarih
                <input name="due" type="date" required />
              </label>
            </div>
            <fieldset>
              <legend>Belge kalemleri</legend>
              {templates.map((item) => (
                <label className="check" key={item.id}>
                  <input name={item.id} type="checkbox" />
                  {item.name} · {item.scope}
                </label>
              ))}
            </fieldset>
            <ErrorText value={error} />
            <button className="primary">Taslak oluştur</button>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function RequestDetail() {
  const { requestId } = useParams();
  const { data, update } = useDemo();
  const request = data.requests.find((entry) => entry.id === requestId);
  const [selected, setSelected] = useState("");
  const [revision, setRevision] = useState(false);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  if (!request)
    return (
      <Heading title="Talep bulunamadı">
        <Link to="/talepler">Taleplere dön</Link>
      </Heading>
    );
  const current = request;
  const customer = customerFor(data, current);
  const item =
    current.items.find((entry) => entry.id === selected) ?? current.items[0];
  const version = item && latest(item);
  function decide(revise: boolean) {
    if (!item || !version) return;
    setError("");
    try {
      update((demo) =>
        review(
          demo,
          current,
          item,
          version.id,
          revise ? "Revizyon istendi" : "Kabul edildi",
          revise ? reason : "",
        ),
      );
      setFeedback(
        revise ? "Revizyon isteği kaydedildi." : "Sürüm kabul edildi.",
      );
      setRevision(false);
    } catch (error) {
      setError(message(error));
    }
  }
  function invite() {
    update((demo) =>
      replaceRequest(demo, {
        ...current,
        open: true,
        invite: { id: id(), expires: expires() },
      }),
    );
  }
  return (
    <>
      <Link className="back" to="/talepler">
        ← Talepler
      </Link>
      <Heading
        title={customer?.name ?? "Talep"}
        context={customer?.site + " tesisi · " + current.period + " dönemi"}
      >
        {customer?.active && !current.open && (
          <button className="primary" onClick={invite}>
            Talebi aç
          </button>
        )}
        {customer?.active && status(current) === "Tamamlandı" && (
          <Link className="button primary" to={"/paketler?talep=" + current.id}>
            Paket oluştur
          </Link>
        )}
      </Heading>
      <section className="request-meta surface">
        <div>
          <small>Talep durumu</small>
          <div className="badges">
            <Badge>{status(current)}</Badge>
            {overdue(current) && <Badge>Gecikti</Badge>}
          </div>
        </div>
        <div>
          <small>Son tarih</small>
          <strong>{date(current.due)}</strong>
        </div>
        <div>
          <small>Kabul edilen kalem</small>
          <strong>
            {accepted(current)} / {current.items.length}
          </strong>
        </div>
      </section>
      {customer?.active && current.open && (
        <div className="access-row">
          {current.invite && current.invite.expires > Date.now() ? (
            <>
              <Link to={"/uretici/" + current.invite.id}>
                Demo üretici bağlantısı ↗
              </Link>
              <button
                onClick={() =>
                  update((demo) =>
                    replaceRequest(demo, { ...current, invite: undefined }),
                  )
                }
              >
                Daveti iptal et
              </button>
            </>
          ) : (
            <button onClick={invite}>Yeni demo daveti oluştur</button>
          )}
        </div>
      )}
      <div className="request-grid">
        <section className="surface document-list">
          <h2>Belge kalemleri</h2>
          {current.items.map((entry) => (
            <button
              key={entry.id}
              className={
                "document " + (entry.id === item?.id ? "selected" : "")
              }
              aria-pressed={entry.id === item?.id}
              onClick={() => {
                setSelected(entry.id);
                setError("");
                setFeedback("");
              }}
            >
              <span className="document-icon" aria-hidden="true">
                ▤
              </span>
              <span>
                <strong>{entry.name}</strong>
                <small>{entry.scope}</small>
                <Badge>{latest(entry)?.status ?? "Bekliyor"}</Badge>
              </span>
            </button>
          ))}
        </section>
        {item && (
          <section className="surface detail">
            <h2>{item.name}</h2>
            <p className="muted">{item.scope}</p>
            <h3>Sürüm geçmişi</h3>
            {item.versions.length ? (
              [...item.versions].reverse().map((entry, index) => (
                <article className="version" key={entry.id}>
                  <div className="version-title">
                    <strong>
                      v{item.versions.length - index}
                      {index === 0 ? " · Güncel sürüm" : ""}
                    </strong>
                    <Badge>{entry.status}</Badge>
                  </div>
                  <button className="file-link" onClick={() => download(entry)}>
                    {entry.name} ↓
                  </button>
                  {entry.reason && (
                    <p className="notice">
                      <strong>Revizyon gerekçesi</strong>
                      <br />
                      {entry.reason}
                    </p>
                  )}
                </article>
              ))
            ) : (
              <p className="empty">Bu kaleme henüz dosya yüklenmedi.</p>
            )}
            {customer?.active &&
              current.open &&
              version?.status === "İncelemede" && (
                <div className="actions">
                  <button className="primary" onClick={() => decide(false)}>
                    Sürümü kabul et
                  </button>
                  <button
                    onClick={() => {
                      setError("");
                      setReason("");
                      setRevision(true);
                    }}
                  >
                    Revizyon iste
                  </button>
                </div>
              )}
            <p role="status" className="feedback">
              {feedback}
            </p>
            {!revision && <ErrorText value={error} />}
          </section>
        )}
      </div>
      {revision && (
        <Dialog
          title="Revizyon iste"
          close={() => {
            setRevision(false);
            setError("");
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              decide(true);
            }}
          >
            <label>
              Revizyon gerekçesi
              <textarea
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={4}
              />
            </label>
            <ErrorText value={error} />
            <button className="primary">Revizyon isteğini kaydet</button>
          </form>
        </Dialog>
      )}
    </>
  );
}
