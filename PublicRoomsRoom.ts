import { Room, matchMaker } from "colyseus";

/** Diretório de salas públicas do Money Town. */
export class PublicRoomsRoom extends Room {
    maxClients = 100;
    private atualizando = false;

    onCreate() {
        console.log("[PUBLIC ROOMS] Diretorio iniciado.");
        this.setSimulationInterval(() => {
            void this.enviarSalasPublicas();
        }, 2000);
    }

    onJoin() {
        void this.enviarSalasPublicas();
    }

    private async enviarSalasPublicas() {
        if (this.atualizando) return;
        this.atualizando = true;

        try {
            const salas = await matchMaker.query({
                name: "my_room",
                private: false,
                locked: false,
            });

            const publicas = salas.filter((sala) =>
                sala.metadata?.mode === "public" &&
                (sala.metadata?.status ?? "waiting") === "waiting"
            );

            this.broadcast("rooms_begin", {});

            for (const sala of publicas) {
                const meta = sala.metadata ?? {};
                const steamIds = [
                    meta.steamId0,
                    meta.steamId1,
                    meta.steamId2,
                    meta.steamId3,
                ].map((id) =>
                    typeof id === "string" && /^\d{17}$/.test(id) ? id : ""
                );

                // Enviar somente tipos primitivos. A extensao Colyseus do
                // GameMaker pode interpretar arrays em mensagens como 0.0.
                this.broadcast("public_room", {
                    roomId: sala.roomId,
                    clients: sala.clients,
                    maxClients: sala.maxClients,
                    mode: "public",
                    status: meta.status ?? "waiting",
                    steamId0: steamIds[0],
                    steamId1: steamIds[1],
                    steamId2: steamIds[2],
                    steamId3: steamIds[3],
                });

                if (sala.clients > 0 && !steamIds.some(Boolean)) {
                    console.warn(
                        `[PUBLIC ROOMS] Sala ${sala.roomId} sem Steam IDs nos metadados.`
                    );
                }
            }

            this.broadcast("rooms_end", { count: publicas.length });
        } catch (error) {
            console.error("[PUBLIC ROOMS] Falha ao listar partidas:", error);
        } finally {
            this.atualizando = false;
        }
    }
}
