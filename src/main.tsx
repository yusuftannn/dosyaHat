import { StrictMode, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  NavLink,
  Outlet,
  Route,
  Routes,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { seed, type Demo } from "./demo";
import { Portfolio, RequestList, RequestDetail } from "./work";
import { Producer, Recipient, Packages } from "./sharing";
import { DemoContext, NavIcon, Sidebar, useDemo } from "./ui";
import { InternalPanel, Login } from "./internal";
import { ProducerAccess } from "./producer-access";
import { RecipientAccess } from "./recipient-access";
import "@fontsource-variable/instrument-sans";
import "./style.css";

function Layout() {
  const location = useLocation();
  return (
    <div className="layout">
      <Sidebar label="Çalışma alanı" brand={<Link to="/talepler" className="brand">
        <span aria-hidden="true">D</span> DosyaHat
      </Link>} footer={<div className="account">
          <span aria-hidden="true">MK</span>
          <div>
            Marmara Karbon<small>Danışmanlık firması yöneticisi</small>
          </div>
        </div>}>
        <NavLink to="/portfoy"><NavIcon name="customers" />Müşteri portföyü</NavLink>
        <NavLink to="/talepler" className={({ isActive }) => isActive || location.pathname === "/" ? "active" : ""}><NavIcon name="requests" />Talepler</NavLink>
        <NavLink to="/paketler"><NavIcon name="packages" />Teslim paketleri</NavLink>
      </Sidebar>
      <main>
        <Outlet />
      </main>
    </div>
  );
}

function DemoTools() {
  const { data, update, resetAccess } = useDemo();
  const navigate = useNavigate();
  const request = data.requests.find((entry) => entry.invite);
  const packet = [...data.packages].reverse().find((entry) => entry.published);
  return (
    <details className="demo-tools">
      <summary>Demo kontrolleri</summary>
      <nav aria-label="Demo görünümleri">
        <Link to="/talepler/pilot">Danışman görünümü</Link>
        {request?.invite && (
          <Link to={"/uretici/" + request.invite.id}>Üretici görünümü</Link>
        )}
        {packet && <Link to={"/alici/" + packet.id}>Alıcı görünümü</Link>}
        <button
          onClick={() => {
            update(seed);
            resetAccess();
            navigate("/talepler/pilot");
          }}
        >
          Başlangıç verisini yükle
        </button>
      </nav>
    </details>
  );
}

function App() {
  const { pathname } = useLocation();
  const isLive = /^\/(giris|panel|uretici-erisim|alici-erisim)(\/|$)/.test(pathname);
  const [data, setData] = useState(seed);
  const dataRef = useRef(data);
  const [access, setAccess] = useState<Record<string, number>>({});
  function update(operation: (demo: Demo) => Demo) {
    const next = operation(dataRef.current);
    const changed = next !== dataRef.current;
    dataRef.current = next;
    setData(next);
    return changed;
  }
  return (
    <DemoContext.Provider
      value={{
        data,
        update,
        access,
        verify: (key) =>
          setAccess((current) => ({
            ...current,
            [key]: Date.now() + 12 * 3600000,
          })),
        resetAccess: () => setAccess({}),
      }}
    >
      <Routes>
        <Route path="giris" element={<Login />} />
        <Route path="panel/*" element={<InternalPanel />} />
        <Route path="uretici-erisim" element={<ProducerAccess />} />
        <Route path="alici-erisim" element={<RecipientAccess />} />
        <Route element={<Layout />}>
          <Route index element={<RequestList />} />
          <Route path="portfoy" element={<Portfolio />} />
          <Route path="talepler" element={<RequestList />} />
          <Route path="talepler/:requestId" element={<RequestDetail />} />
          <Route path="paketler" element={<Packages />} />
        </Route>
        <Route path="uretici/:token" element={<Producer />} />
        <Route path="alici/:token" element={<Recipient />} />
        <Route
          path="*"
          element={
            <main>
              <h1>Sayfa bulunamadı</h1>
              <Link to="/talepler">Taleplere dön</Link>
            </main>
          }
        />
      </Routes>
      {!isLive && <DemoTools />}
    </DemoContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
