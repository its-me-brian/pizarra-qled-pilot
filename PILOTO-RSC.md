# PizarraQLED — andamiaje del piloto

Baseline congelado: `89b5038`.  
Alcance de este kit: instalación/configuración de rsc en un commit separado y contrato del E2E.  
No contiene cambios de comportamiento funcional.

## 1. Preparar el baseline

En PowerShell:

```powershell
cd "C:\Users\ThinkPad T470p\Documents\deepseek-harness\PizarraQLED"
git status
git tag baseline-89b5038 89b5038
```

No continuar si `git status` muestra cambios sin commit.

## 2. Commit A — rsc, aislado

Ejecutar interactivamente:

```powershell
npx @ericrisco/rsc@latest onboard
```

Respuestas propuestas:

- Nivel: técnico.
- Proyecto: software.
- Objetivo: Verificación E2E reproducible de hand tracking en PizarraQLED, sin cambios funcionales durante el andamiaje del piloto.
- Targets: opencode y deepseek.
- `main`: cerrado; trabajo por ramas y PRs.
- Aislamiento por worktrees: activado.
- Knowledge sync: activado.
- Skills: solo las necesarias para el stack real, más worktrees, parallel, verify, review y agent-eval si el plan las ofrece.

Revisar el plan completo antes de aceptar. No aceptar si instala skills o agentes sin justificación. Después:

```powershell
git status
npx @ericrisco/rsc doctor
```

Agregar explícitamente los archivos generados que rsc indique versionar. Como mínimo, revisar `.rsc.json` y los directorios `01-TOOLS/` y `02-DOCS/` si fueron creados. No usar `git add .` a ciegas: `.rsc/`, runtime, cachés y secretos locales no deben entrar.

```powershell
git add .rsc.json 01-TOOLS 02-DOCS
# Agregar también cualquier configuración de OpenCode/DeepSeek que rsc haya generado.
git commit -m "chore(harness): install rsc project harness"
```

Si algún path no existe, omitirlo. Revisar el diff staged antes de commitear.

## 3. Commit B — contrato del E2E, también aislado

Copiar `contratos/E2E-hand-presence.yaml` al repo. Antes de commitearlo, contrastar su forma con `contratos/T1-greet.yaml` del lab: los campos fueron tomados del contrato v0.3 validado, pero el formato exacto de `evidence` debe coincidir con el parser real.

```powershell
git add contratos/E2E-hand-presence.yaml
git commit -m "chore(pilot): add hand presence E2E contract"
```

El contrato entra por `main` como paso de planner. No se crea desde el worktree de la tarea.

## 4. Recién después

- Portar board/gate del lab en otro commit revisable.
- Configurar CI con `gate.mjs --ci` y required check.
- Configurar CODEOWNERS para contratos, specs, gate, board, workflows y riesgo.
- Usar identidades GitHub/App distintas para autor y reviewer.
- Ejecutar plan, claim y el E2E.

## Criterio de parada

El E2E no puede corregir `src/hand.js`, `src/homography.js` ni la lógica de pinza. Si aparece un defecto funcional, la tarea termina `blocked` o `needs_context` y se crea una tarea separada. Esto evita repetir el commit mixto `89b5038`.

Sin nocturno ni auto-merge hasta que CI, revisión independiente y rollback estén demostrados.
