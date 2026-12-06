export type Decision = "İncelemede" | "Kabul edildi" | "Revizyon istendi";
export type Version = {
  id: string;
  name: string;
  status: Decision;
  digest: string;
  reason?: string;
  file?: File;
};
export type Item = {
  id: string;
  name: string;
  scope: "Tesis" | "Alüminyum profil";
  versions: Version[];
};
export type Customer = {
  id: string;
  name: string;
  site: string;
  active: boolean;
};
export type Request = {
  id: string;
  customer: string;
  period: string;
  due: string;
  open: boolean;
  items: Item[];
  invite?: { id: string; expires: number };
};
export type Selection = { item: string; version: string; label: string };
export type Package = {
  id: string;
  request: string;
  title: string;
  language: "tr" | "en";
  email: string;
  selections: Selection[];
  published?: {
    expires: number;
    revoked: boolean;
    customer: string;
    site: string;
    period: string;
    files: { label: string; version: Version }[];
  };
};
export type Demo = {
  customers: Customer[];
  requests: Request[];
  packages: Package[];
};
export const code = "246810";
export const limit = 1;
export const id = () => crypto.randomUUID();
export const expires = () => Date.now() + 7 * 86400000;
export const latest = (item: Item) => item.versions.at(-1);
export const accepted = (request: Request) =>
  request.items.filter((item) => latest(item)?.status === "Kabul edildi")
    .length;
export const status = (request: Request) =>
  !request.open
    ? "Taslak"
    : request.items.length > 0 && accepted(request) === request.items.length
      ? "Tamamlandı"
      : "Açık";
export const overdue = (request: Request) =>
  status(request) === "Açık" &&
  request.due <
    new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Istanbul" }).format(
      new Date(),
    );
export const templates: Pick<Item, "id" | "name" | "scope">[] = [
  { id: "electric", name: "Tesis elektrik tüketim tablosu", scope: "Tesis" },
  {
    id: "product",
    name: "Alüminyum profil üretim özeti",
    scope: "Alüminyum profil",
  },
  { id: "gas", name: "Tesis doğal gaz tüketim tablosu", scope: "Tesis" },
];
const sampleCSV = "donem,deger\n2026,120\n";
export function seed(): Demo {
  return {
    customers: [
      { id: "metal", name: "Örnek Metal", site: "Gebze", active: true },
      {
        id: "archive",
        name: "Anadolu Alüminyum Üretim ve İhracat Sanayi",
        site: "Bursa",
        active: false,
      },
    ],
    requests: [
      {
        id: "pilot",
        customer: "metal",
        period: "2026",
        due: "2026-12-04",
        open: true,
        invite: { id: "pilot", expires: expires() },
        items: templates.map((item, i) => ({
          ...item,
          versions:
            i === 2
              ? []
              : [
                  {
                    id: item.id + "-v1",
                    name:
                      i === 0
                        ? "elektrik-tuketimi-2026.csv"
                        : "aluminyum-profil-uretim-ozeti-2026.csv",
                    status: "İncelemede",
                    digest:
                      "d64194186107490e015c360d914d07652ee9985e201e501f6092802d2b8cf77d",
                  },
                ],
        })),
      },
    ],
    packages: [],
  };
}
export const customerFor = (demo: Demo, request: Request) =>
  demo.customers.find((customer) => customer.id === request.customer);
export const inviteRequest = (demo: Demo, token: string) =>
  demo.requests.find((request) => request.invite?.id === token);
export function uploadAccess(demo: Demo, token: string) {
  const request = inviteRequest(demo, token);
  return request?.open &&
    request.invite &&
    request.invite.expires > Date.now() &&
    customerFor(demo, request)?.active
    ? request
    : undefined;
}
export function recipientAccess(demo: Demo, token: string) {
  const packet = demo.packages.find((entry) => entry.id === token);
  const request =
    packet && demo.requests.find((entry) => entry.id === packet.request);
  if (
    request &&
    customerFor(demo, request)?.active &&
    packet?.published &&
    !packet.published.revoked &&
    packet.published.expires > Date.now()
  )
    return packet;
}
export function replaceRequest(demo: Demo, request: Request): Demo {
  return {
    ...demo,
    requests: demo.requests.map((entry) =>
      entry.id === request.id ? request : entry,
    ),
  };
}
export function replacePackage(demo: Demo, packet: Package): Demo {
  return {
    ...demo,
    packages: demo.packages.some((entry) => entry.id === packet.id)
      ? demo.packages.map((entry) => (entry.id === packet.id ? packet : entry))
      : [...demo.packages, packet],
  };
}
export function review(
  demo: Demo,
  request: Request,
  item: Item,
  version: string,
  decision: Decision,
  reason: string,
): Demo {
  const current = demo.requests.find((entry) => entry.id === request.id);
  const target = current?.items.find((entry) => entry.id === item.id);
  const file = target && latest(target);
  if (
    !current?.open ||
    !target ||
    !file ||
    !customerFor(demo, current)?.active ||
    file.id !== version ||
    file.status !== "İncelemede"
  )
    throw Error("Sürüm artık incelemeye açık değil.");
  if (decision === "Revizyon istendi" && !reason.trim())
    throw Error("Revizyon gerekçesini yazın.");
  return replaceRequest(demo, {
    ...current,
    items: current.items.map((entry) =>
      entry.id !== item.id
        ? entry
        : {
            ...target,
            versions: target.versions.map((entry) =>
              entry.id !== version
                ? entry
                : {
                    ...file,
                    status: decision,
                    reason: reason.trim() || undefined,
                  },
            ),
          },
    ),
  });
}
export function setCustomer(demo: Demo, customer: Customer): Demo {
  const before = demo.customers.find((entry) => entry.id === customer.id);
  if (
    customer.active &&
    !before?.active &&
    demo.customers.filter((entry) => entry.active).length >= limit
  )
    throw Error(
      "Aktif müşteri limiti dolu. Yer açmak için bir müşteriyi arşivleyin.",
    );
  const affected = demo.requests.filter(
    (entry) => entry.customer === customer.id,
  );
  return {
    customers: before
      ? demo.customers.map((entry) =>
          entry.id === customer.id ? customer : entry,
        )
      : [...demo.customers, customer],
    requests: customer.active
      ? demo.requests
      : demo.requests.map((entry) =>
          entry.customer === customer.id
            ? { ...entry, invite: undefined }
            : entry,
        ),
    packages: customer.active
      ? demo.packages
      : demo.packages.map((entry) =>
          entry.published &&
          affected.some((request) => request.id === entry.request)
            ? { ...entry, published: { ...entry.published, revoked: true } }
            : entry,
        ),
  };
}
export function validateFile(file: File) {
  if (!/\.(pdf|xlsx|csv)$/i.test(file.name))
    throw Error("PDF, XLSX veya CSV dosyası seçin.");
  if (file.size > 25_000_000) throw Error("Dosya en fazla 25 MB olabilir.");
  if (!file.size) throw Error("Dosya boş. İçerik bulunan bir dosya seçin.");
}
export async function digest(file: File) {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
export function recordUpload(
  demo: Demo,
  token: string,
  itemId: string,
  file: File,
  hash: string,
  attempt: string,
): Demo {
  const request = uploadAccess(demo, token);
  if (!request) throw Error("Talep erişimi kapalı.");
  validateFile(file);
  const item = request.items.find((entry) => entry.id === itemId);
  if (!item) throw Error("Belge kalemi bulunamadı.");
  if (
    item.versions.some((entry) => entry.id === attempt) ||
    latest(item)?.digest === hash
  )
    return demo;
  return replaceRequest(demo, {
    ...request,
    items: request.items.map((entry) =>
      entry.id !== itemId
        ? entry
        : {
            ...entry,
            versions: [
              ...entry.versions,
              {
                id: attempt,
                name: file.name,
                status: "İncelemede",
                digest: hash,
                file,
              },
            ],
          },
    ),
  });
}
export function packageFiles(demo: Demo, packet: Package) {
  const request = demo.requests.find((entry) => entry.id === packet.request);
  const customer = request && customerFor(demo, request);
  if (!request || !customer?.active)
    throw Error("Paket için aktif müşteri gerekir.");
  if (status(request) !== "Tamamlandı")
    throw Error(
      "Talep yeniden incelemede. Tüm kalemler kabul edildiğinde seçimi güncelleyin.",
    );
  if (!packet.selections.length) throw Error("En az bir belge seçin.");
  const files = packet.selections.map((selection) => {
    const item = request.items.find((entry) => entry.id === selection.item);
    const version = item && latest(item);
    if (
      !item ||
      !version ||
      version.id !== selection.version ||
      version.status !== "Kabul edildi"
    )
      throw Error("Seçilen sürüm güncel değil. Belge seçimini güncelleyin.");
    if (packet.language === "en" && !selection.label.trim())
      throw Error("Seçili her belge için İngilizce görünen ad girin.");
    return {
      label: packet.language === "en" ? selection.label.trim() : item.name,
      version: { ...version },
    };
  });
  if (!packet.title.trim())
    throw Error(
      packet.language === "en"
        ? "İngilizce paket başlığı girin."
        : "Paket başlığı girin.",
    );
  return {
    files,
    customer: customer.name,
    site: customer.site,
    period: request.period,
  };
}
export function savePackage(
  demo: Demo,
  packet: Package,
  publish: boolean,
): Demo {
  if (demo.packages.some((entry) => entry.id === packet.id && entry.published))
    throw Error("Bu paket yayımlanmış.");
  const snapshot = packageFiles(demo, packet);
  if (publish && !/^\S+@\S+\.\S+$/.test(packet.email.trim()))
    throw Error("Geçerli bir alıcı e-postası girin.");
  return replacePackage(
    demo,
    publish
      ? {
          ...packet,
          published: { ...snapshot, expires: expires(), revoked: false },
        }
      : packet,
  );
}
export function download(version: Version) {
  const url = URL.createObjectURL(
    version.file ?? new Blob([sampleCSV], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = version.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
