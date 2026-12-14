import { SERVER_URL } from "../config";
import "./ServerDown.css";

/**
 * Shown instead of the welcome wizard when the app can't reach its Elodyne server. Treating
 * "can't reach the server" as "fresh install" made the wizard create a second project and
 * person in an existing database as soon as the server came back.
 */
export function ServerDown({ reason }: { reason: string }) {
  return (
    <div className="sd-backdrop" role="alert">
      <div className="sd-card">
        <h2 className="sd-title">No se puede conectar con el servidor de Elodyne</h2>
        <p className="sd-text">
          La ventana no encuentra el servidor en <code>{SERVER_URL}</code>, así que no sabe si ya
          tienes datos. Para no crear nada por error, no se muestra la bienvenida.
        </p>
        {import.meta.env.DEV ? (
          <p className="sd-text">
            En desarrollo el servidor no arranca solo: en otra terminal, en la carpeta del proyecto,
            ejecuta <code>cargo run -p elodyne-core</code> y pulsa «Reintentar».
          </p>
        ) : (
          <p className="sd-text">
            El servidor se inicia con la aplicación y no respondió a tiempo. Pulsa «Reintentar»; si
            sigue igual, elige «Salir» en el icono de la bandeja y abre Elodyne de nuevo.
          </p>
        )}
        <p className="sd-reason">Detalle: {reason}</p>
        <button className="sd-retry" onClick={() => window.location.reload()}>Reintentar</button>
      </div>
    </div>
  );
}
