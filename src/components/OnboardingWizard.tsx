import { useState, useRef } from "react";
import "./OnboardingWizard.css";
import { createUser, updateUser } from "../lib/api/users";

interface Props {
  onComplete: () => void;
}

/**
 * First run: it only asks for the person's name. The server creates the user's own person on
 * first use; projects are created later from the "+" menu of the desktop tabs, and Claude Code
 * is connected the first time a project is created.
 */
export function OnboardingWizard({ onComplete }: Props) {
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // What already succeeded, so a retry after a failure does not repeat it.
  const userCreated = useRef(false);

  const canContinue = name.trim().length >= 2;

  async function handleStart() {
    if (!canContinue || loading) return;
    setLoading(true);
    setError("");
    try {
      if (!userCreated.current) {
        await createUser({ name: name.trim() });
        userCreated.current = true;
      }
      // Onboarding counts as done only once everything above worked.
      await updateUser({ onboarding_completed: true });
      onComplete();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Error al crear el usuario");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="onboarding-backdrop">
      <div className="onboarding-card">
        <div className="onboarding-body">
          <h2 className="onboarding-title">¿Cómo te llamas?</h2>
          <p className="onboarding-subtitle">
            Tu nombre aparece como autor de lo que se guarda en Elodyne.
          </p>
          <input
            className="onboarding-input"
            type="text"
            placeholder="Tu nombre o alias"
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") void handleStart(); }}
            autoFocus
            maxLength={80}
          />
          <p className="onboarding-error">{error}</p>
          <div className="onboarding-footer">
            <button
              className="onboarding-btn-primary"
              onClick={() => void handleStart()}
              disabled={!canContinue || loading}
            >
              {loading ? <><span className="onboarding-spinner" />Creando...</> : "Empezar →"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
