# Yugi Duel Arena — Plataforma Web de Salas de Duelo (GOAT & Multi-Formato)

Plataforma web multijugador con acciones y cadenas automáticas basada en **`edo9300/ygopro-core` (C++17)**, **`ProjectIgnis/CardScripts`**, **`ProjectIgnis/BabelCDB`**, **`ProjectIgnis/LFLists`** y caché inteligente de imágenes sobre **YGOPRODeck API v7**.

## Características Principales

- **Motor Oficial Autoritativo (`ocgcore.dll` / `.so` vía `koffi`)**:
  - Resolución automática de reglas, cadenas (modos `Auto`, `On`, `Off`), prioridades y cálculo de daño en el servidor.
  - **Filtro Anti-Trampas (Fog of War)**: El servidor oculta los códigos (`code = 0`) de las cartas en la mano rival, cartas boca abajo y mazos antes de transmitir estados por WebSocket.
- **Multi-Formato con Foco en GOAT (2005.04)**:
  - **GOAT (`DUEL_MODE_GOAT` + `GOAT.lflist.conf`)**: Prioridad de efectos de ignición, robo en turno 1, erratas originales de 2005 (*Sinister Serpent*, *Sangan*, *Ring of Destruction*, *BLS*, etc.) y conversión automática de códigos estándar a códigos GOAT al importar mazos `.ydk`.
  - Formatos adicionales listos para jugar: **TCG Estándar (MR5)**, **OCG (MR5)**, **Tradicional**, **Clásico Sincronía (MR2 / Edison)**, **Speed Duel** y **Rush Duel**.
- **Modos Single (Bo1) y Match con Side Deck (Bo3)**:
  - Piedra-Papel-Tijera inicial, elección de ir 1.º o 2.º, fase interactiva de **Side Deck** entre duelos validando la conservación exacta del pool registrado y soporte de reconexión automática (`F5`).
- **Caché de Imágenes en Dos Niveles + Límite Estricto de 15 req/seg**:
  - **Cliente**: Almacenamiento permanente de binarios (`Blob`) en `IndexedDB` (`yugi-card-cache-v1`).
  - **Servidor**: Caché persistente en disco (`data/card-cache/images/`).
  - **Cola FIFO `RateLimitedQueue(15)`**: Tanto el servidor como el cliente garantizan no superar jamás **15 peticiones por segundo** hacia YGOPRODeck, dejando en espera ordenada cualquier petición excedente hasta liberar cupos.
- **Cuentas Minimalistas + Tablero 2.5D Multi-Idioma (ES / EN)**:
  - Registro e inicio de sesión únicamente con `usuario`, `contraseña` (hash `scrypt`) y `nick`, con mazo GOAT inicial preconfigurado.
  - Tablero **2.5D con perspectiva CSS 3D**, constructor visual de mazos e interfaz traducible al instante entre **Español** e **Inglés**.

---

## Requisitos

- **Node.js 22.5+ / 24+** (usa `node:sqlite` integrado sin requerir `node-gyp`).
- **Compilador C++17** (Visual Studio Build Tools / Community en Windows, o `g++` en Linux) únicamente al compilar `ygopro-core`.

## Puesta en Marcha Rápida

```bash
# 1. Instalar dependencias del monorepo
npm install

# 2. Compilar ygopro-core nativo (genera native/ocgcore.dll o native/libocgcore.so)
npm run build:core

# 3. Compilar paquetes TypeScript y frontend React
npm run build

# 4. Iniciar servidor unificado (sirve API + WebSockets + Web App en http://localhost:3001)
npm start
```

### Modo Desarrollo (Hot Reload)

En dos terminales:

```bash
npm run dev:server   # Backend Fastify + WS en http://localhost:3001
npm run dev:client   # Vite Dev Server en http://localhost:5173
```

### Ejecutar Suite de Pruebas

```bash
npm test
```
