import { schema, t, type SchemaType } from "@colyseus/schema";

export const Player = schema({
    name: t.string().default(""),

    steamId: t.string().default(""),

    score: t.uint16().default(0),

    money: t.uint32().default(2000000),

    color: t.string().default("red"),

    character: t.uint8().default(0),

    position: t.uint8().default(0),

    laps: t.uint16().default(0),

    extraRollAvailable: t.boolean().default(false),

    // Quantidade de duplas consecutivas.
    consecutiveDoubles: t.uint8().default(0),

    // Movimento especial para a prisão.
    prisonReturnBackward: t.boolean().default(false),

    lastCellType: t.string().default(""),
    lastCellName: t.string().default(""),

    inPrison: t.boolean().default(false),
    prisonAttempts: t.uint8().default(0),
    debtsAvailable: t.uint8().default(1),
});

export type Player = SchemaType<typeof Player>;

export const MyRoomState = schema({
    players: t.map(Player),

    propertyLevels: t.string().default(""),
    propertyColors: t.string().default(""),
    propertyOffer: t.string().default(""),
    propertyOfferSeconds: t.uint8().default(0),

    hostSessionId: t.string().default(""),
    status: t.string().default("waiting"),

    autoStartCountdown: t.uint8().default(0),

    currentTurn: t.string().default(""),
    turnDeadline: t.number().default(0),
    turnCount: t.uint16().default(0),

    dice1: t.uint8().default(0),
    dice2: t.uint8().default(0),

    lastRollBy: t.string().default(""),

    hasRolled: t.boolean().default(false),
    hasMoved: t.boolean().default(false),

    showFirstPlayerMessage: t.boolean().default(false),
    firstPlayerName: t.string().default(""),
    firstPlayerSessionId: t.string().default(""),

    showExtraRollMessage: t.boolean().default(false),
    extraRollPlayerName: t.string().default(""),
    extraRollPlayerSessionId: t.string().default(""),

    extraRollReason: t.string().default(""),

    movementAnnouncementPending: t.boolean().default(false),

    showPrisonMessage: t.boolean().default(false),
    prisonPlayerName: t.string().default(""),
    prisonPlayerSessionId: t.string().default(""),

    // "normal" ou "triple_doubles".
    prisonMessageReason: t.string().default(""),
});

export type MyRoomState = SchemaType<typeof MyRoomState>;