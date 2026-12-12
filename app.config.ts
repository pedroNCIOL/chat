
import {
  defineServer,
  defineRoom,
  monitor,
  playground,
  createRouter,
  createEndpoint,
} from "colyseus";

import { MyRoom } from "./rooms/MyRoom.js";
import { PublicRoomsRoom } from "./rooms/PublicRoomsRoom.js";
import { FriendsRoom } from "./rooms/FriendsRoom.js";
import { PartyRoom } from "./rooms/PartyRoom.js";

const server = defineServer({
  rooms: {

    // Diretorio personalizado de partidas.
    lobby: defineRoom(PublicRoomsRoom),

    // Salas de jogo.
    my_room: defineRoom(MyRoom, {
      maxClients: 4,
    })
      .filterBy(["mode"])
      .enableRealtimeListing(),

    // Sistema de amizades.
    friends: defineRoom(FriendsRoom),

    // Sistema de grupos de jogadores.
    party: defineRoom(PartyRoom),
  },

  routes: createRouter({
    api_hello: createEndpoint("/api/hello", { method: "GET" }, async (ctx) => {
      return { message: "Hello World" };
    }),
  }),

  express: (app) => {

    app.get("/hi", (req, res) => {
      res.send("It's time to kick ass and chew bubblegum!");
    });

    app.get("/api/public-rooms", async (req, res) => {
      try {

        const { matchMaker } = await import("colyseus");

        const rooms = await matchMaker.query({
          name: "my_room",
          private: false,
          locked: false,
        });

        const publicRooms = rooms
          .filter(room => room.metadata?.mode === "public")
          .map(room => ({
            roomId: room.roomId,
            clients: room.clients,
            maxClients: room.maxClients,
            metadata: room.metadata,
          }));

        res.json(publicRooms);

      } catch (error) {

        console.error("Erro ao listar partidas:", error);

        res.status(500).json({
          error: "Não foi possível listar as partidas.",
        });
      }
    });

    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
      app.use("/", playground());
    }
  }
});

export default server;
