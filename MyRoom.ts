import { randomInt } from "node:crypto";
import { Room, Client, CloseCode, Delayed, ServerError } from "colyseus";
import { MyRoomState, Player } from "./schema/MyRoomState.js";


const TURN_DURATION = 15_000;
const BOARD_SIZE = 32;
// Precos de compra dos niveis 1 a 4 e custo de melhoria do nivel 4 para 5.
const PROPERTY_PRICES = [100_000, 200_000, 300_000, 450_000, 200_000] as const;

type PropertyOffer = {
    id: number;
    sessionId: string;
    position: number;
    upgrade: boolean;
    options: { level: number; price: number; unlocked: boolean }[];
    extraReason?: ExtraRollReason;
};
const AUTO_START_DURATION = 10;
const GAME_START_DELAY = 3_000;
const FIRST_PLAYER_MESSAGE_DURATION = 4_000;
const EXTRA_ROLL_MESSAGE_DURATION = 3_000;
const PRISON_MESSAGE_DURATION = 3_000;
const TRIPLE_DOUBLES_MESSAGE_DURATION = 2_000;
const PRISON_CELL = 8;

const INITIAL_PLAYER_MONEY = 2_000_000;
const START_CELL_MONEY_REWARD = 300_000;
const PRISON_ESCAPE_COST = 200_000;
const MAX_PRISON_ATTEMPTS = 3;
const PRISON_ATTEMPT_RESULT_DURATION = 2_000;

type PlayerColor = "red" | "blue" | "green" | "yellow";
type ExtraRollReason = "start" | "doubles";

type CellType =
    | "start"
    | "city"
    | "chance"
    | "special"
    | "tax"
    | "world_tour"
    | "island";

type BoardCell = {
    name: string;
    type: CellType;
    spriteIndex: number;
};

const BOARD: BoardCell[] = [
    { name: "Início", type: "start", spriteIndex: 0 },
    { name: "Granada", type: "city", spriteIndex: 1 },
    { name: "Sevilha", type: "city", spriteIndex: 1 },
    { name: "Madri", type: "city", spriteIndex: 1 },
    { name: "Bali", type: "city", spriteIndex: 2 },
    { name: "Hong Kong", type: "city", spriteIndex: 3 },
    { name: "Pequim", type: "city", spriteIndex: 3 },
    { name: "Kansai", type: "city", spriteIndex: 3 },
    { name: "Prisão", type: "island", spriteIndex: 4 },
    { name: "Veneza", type: "city", spriteIndex: 5 },
    { name: "Milão", type: "city", spriteIndex: 5 },
    { name: "Roma", type: "city", spriteIndex: 5 },
    { name: "Sorte", type: "chance", spriteIndex: 6 },
    { name: "Hamburgo", type: "city", spriteIndex: 7 },
    { name: "Chipre", type: "city", spriteIndex: 8 },
    { name: "Berlim", type: "city", spriteIndex: 9 },
    { name: "Copa do Mundo", type: "special", spriteIndex: 10 },
    { name: "Londres", type: "city", spriteIndex: 11 },
    { name: "Rio de Janeiro", type: "city", spriteIndex: 12 },
    { name: "Sydney", type: "city", spriteIndex: 13 },
    { name: "Sorte", type: "chance", spriteIndex: 14 },
    { name: "Chicago", type: "city", spriteIndex: 15 },
    { name: "Las Vegas", type: "city", spriteIndex: 15 },
    { name: "Nova Iorque", type: "city", spriteIndex: 15 },
    { name: "Volta ao Mundo", type: "world_tour", spriteIndex: 16 },
    { name: "Egito", type: "city", spriteIndex: 17 },
    { name: "Lion", type: "city", spriteIndex: 18 },
    { name: "Paris", type: "city", spriteIndex: 18 },
    { name: "Sorte", type: "chance", spriteIndex: 19 },
    { name: "São Paulo", type: "city", spriteIndex: 20 },
    { name: "Impostos", type: "tax", spriteIndex: 21 },
    { name: "Dubai", type: "city", spriteIndex: 20 }
];

export class MyRoom extends Room<{ state: MyRoomState }> {
    maxClients = 4;
    state = new MyRoomState();

    private board: BoardCell[] = BOARD.map(cell => ({ ...cell }));
    private properties = new Map<number, { owner: string; level: number; color: string }>();
    private propertyOfferSequence = 0;
    private pendingPropertyOffer?: PropertyOffer;
    private propertyOfferTimer?: Delayed;
    private propertyOfferExpiresAt = 0;

    private turnTimeout?: Delayed;
    private autoStartInterval?: Delayed;
    private startDelay?: Delayed;
    private firstPlayerMessageDelay?: Delayed;
    private extraRollMessageDelay?: Delayed;
    private prisonMessageDelay?: Delayed;
    private prisonAttemptDelay?: Delayed;

    private mode: "public" | "private" = "public";

    private playerJoinOrder: string[] = [];

    // --------------------------------------------------
    // AGUARDAR A CHEGADA VISUAL DOS JOGADORES
    // --------------------------------------------------


    private pendingMovementAnnouncement?: {
        sessionId: string;
        type: "prison" | "extra" | "none" | "triple_prison";
        reason?: ExtraRollReason;
        arrivedClients: Set<string>;
    };


    private readonly PLAYER_COLORS: PlayerColor[] = [
        "red",
        "blue",
        "green",
        "yellow"
    ];

    private readonly CODE_CHARACTERS =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

    private readonly CODE_CHANNEL = "$money_town_room_codes";

    // --------------------------------------------------
    // ALEATORIZAR POSIÇÃO DAS CIDADES ESPECIAIS
    // --------------------------------------------------

    private randomizeSpecialCities() {
        const specialGroups = [
            { name: "Bali", positions: [3, 4, 5] },
            { name: "Chipre", positions: [13, 14, 15] },
            { name: "Rio de Janeiro", positions: [17, 18, 19] },
            { name: "Egito", positions: [25, 26, 27] }
        ];

        console.log("==================================");
        console.log("SORTEANDO POSIÇÕES DAS CIDADES ESPECIAIS");

        for (const group of specialGroups) {
            const currentIndex = this.board.findIndex(
                cell => cell.name === group.name
            );

            if (currentIndex === -1) {
                console.log(
                    `ERRO: cidade especial ${group.name} não encontrada.`
                );
                continue;
            }

            const randomIndex = Math.floor(
                Math.random() * group.positions.length
            );

            const targetPosition = group.positions[randomIndex];

            const previousCell = this.board[targetPosition];
            const specialCell = this.board[currentIndex];

            this.board[currentIndex] = previousCell;
            this.board[targetPosition] = specialCell;

            console.log(
                `${group.name}: posição ${currentIndex} -> ${targetPosition}`
            );

            console.log(
                `Casa deslocada: ${previousCell.name} (${targetPosition} -> ${currentIndex})`
            );
        }

        console.log("==================================");
        console.log("TABULEIRO FINAL:");

        this.board.forEach((cell, index) => {
            console.log(
                `Posição ${index}: ${cell.name} | Sprite: ${cell.spriteIndex}`
            );
        });

        console.log("==================================");
    }

    // --------------------------------------------------
    // ENVIAR TABULEIRO ATUALIZADO PARA TODOS OS JOGADORES
    // --------------------------------------------------

    private broadcastBoard() {
        const boardData = this.board.map((cell, index) => ({
            position: index,
            name: cell.name,
            type: cell.type,
            spriteIndex: cell.spriteIndex
        }));

        this.broadcast("board_data", JSON.stringify(boardData));

        console.log(
            `Tabuleiro atualizado enviado para todos os jogadores: ${boardData.length} casas.`
        );
    }


    // --------------------------------------------------
    // AGENDAR ANÚNCIO APÓS A CHEGADA VISUAL
    // --------------------------------------------------

    private queueMovementAnnouncement(
        sessionId: string,
        type: "prison" | "extra" | "none" | "triple_prison",
        reason?: ExtraRollReason
    ) {

        this.pendingMovementAnnouncement = {
            sessionId,
            type,
            reason,
            arrivedClients: new Set<string>()
        };

        this.turnTimeout?.clear();
        this.turnTimeout = undefined;

        this.state.turnDeadline = 0;
        this.state.movementAnnouncementPending = true;

        console.log(
            `Aguardando todos os jogadores confirmarem a chegada de ${sessionId} antes de liberar a próxima etapa.`
        );
    }




    // --------------------------------------------------
    // VERIFICAR SE TODOS OS CLIENTES CHEGARAM
    // --------------------------------------------------

    private finishMovementAnnouncementIfReady(
        departedSessionId?: string
    ) {

        const pending = this.pendingMovementAnnouncement;

        if (!pending) {
            return;
        }

        const connectedSessionIds = this.clients
            .map(client => client.sessionId)
            .filter(sessionId => sessionId !== departedSessionId);

        const everyoneArrived = connectedSessionIds.every(
            sessionId => pending.arrivedClients.has(sessionId)
        );

        if (!everyoneArrived) {
            return;
        }

        this.pendingMovementAnnouncement = undefined;
        this.state.movementAnnouncementPending = false;

        if (!this.state.players.has(pending.sessionId)) {
            return;
        }

        console.log(
            `Todos os jogadores confirmaram a chegada de ${pending.sessionId}.`
        );

        if ((pending.type === "none" || pending.type === "extra") &&
            this.openPropertyOffer(pending.sessionId, pending.reason)) return;

        // --------------------------------------------------
        // PRISÃO NORMAL
        // --------------------------------------------------

        if (pending.type === "prison") {

            this.showPrisonAnnouncement(pending.sessionId);
        }

        // --------------------------------------------------
        // TERCEIRA DUPLA CONSECUTIVA
        // --------------------------------------------------

        else if (pending.type === "triple_prison") {
            const player = this.state.players.get(pending.sessionId);
            if (player && this.state.currentTurn === pending.sessionId) {
                player.inPrison = true;
                this.nextTurn();
            }
        }

        // --------------------------------------------------
        // ROLAGEM EXTRA
        // --------------------------------------------------

        else if (pending.type === "extra" && pending.reason) {

            this.showExtraRollAnnouncement(
                pending.sessionId,
                pending.reason
            );
        }
    }



    private openPropertyOffer(sessionId: string, extraReason?: ExtraRollReason): boolean {
        const player = this.state.players.get(sessionId);
        if (!player || this.state.currentTurn !== sessionId) return false;

        const position = player.position;
        const cell = this.board[position];
        if (!cell || cell.type === "start" || cell.type === "island" ||
            cell.type === "special" || cell.type === "world_tour") return false;

        const property = this.properties.get(position);
        const upgrade = property !== undefined;
        if (property && (property.owner !== sessionId || property.level !== 4)) return false;

        const levels = upgrade ? [5] : [1, 2, 3, 4];
        const offer = {
            id: ++this.propertyOfferSequence,
            sessionId,
            position,
            name: cell.name,
            color: player.color,
            upgrade,
            options: levels.map(level => ({
                level,
                price: PROPERTY_PRICES[level - 1],
                unlocked: level !== 4 || player.laps > 0
            }))
        };

        this.pendingPropertyOffer = { ...offer, extraReason };
        this.state.propertyOffer = JSON.stringify(offer);

        if (!offer.upgrade) {
            const startedAt = this.clock.currentTime;
            this.propertyOfferExpiresAt = startedAt + 15_000;

            this.propertyOfferTimer = this.clock.setInterval(() => {
                if (this.pendingPropertyOffer?.id !== offer.id) return;

                const now = this.clock.currentTime;
                if (now >= this.propertyOfferExpiresAt) {
                    this.nextTurn();
                    return;
                }

                if (now >= startedAt + 5_000) {
                    this.state.propertyOfferSeconds =
                        Math.ceil((this.propertyOfferExpiresAt - now) / 1_000);
                }
            }, 100);
        }

        return true;
    }
    private closePropertyOffer() {
    this.propertyOfferTimer?.clear();
    this.propertyOfferTimer = undefined;
    this.propertyOfferExpiresAt = 0;
    this.pendingPropertyOffer = undefined;
    this.state.propertyOffer = "";
    this.state.propertyOfferSeconds = 0;
}

private resolvePropertyOffer(client: Client, data: { offerId?: number; level?: number }) {
    const offer = this.pendingPropertyOffer;
    const sessionId = client.sessionId;

    if (!offer || this.state.status !== "playing" || this.state.currentTurn !== sessionId ||
        offer.sessionId !== sessionId || data?.offerId !== offer.id) return;

    const player = this.state.players.get(sessionId);
    if (!player || player.position !== offer.position) return;

    if (!offer.upgrade && this.clock.currentTime >= this.propertyOfferExpiresAt) {
        this.nextTurn();
        return;
    }

    if (data.level === 0) {
        if (!offer.upgrade) return;
    } else {
        const option = offer.options.find(entry => entry.level === data.level);
        const property = this.properties.get(offer.position);

        if (!option || !option.unlocked || player.money < option.price ||
            (offer.upgrade
                ? property?.owner !== sessionId || property.level !== 4
                : property !== undefined)) {
            client.send("action_error", "Esta compra nao esta disponivel.");
            return;
        }

        player.money -= option.price;
        this.properties.set(offer.position, {
            owner: sessionId,
            level: option.level,
            color: player.color
        });
        this.syncPropertyLevels();
    }

    if (!offer.upgrade) {
        this.nextTurn();
        return;
    }

    this.closePropertyOffer();
    if (offer.extraReason) {
        this.showExtraRollAnnouncement(sessionId, offer.extraReason);
    }
}

    private syncPropertyLevels() {
        this.state.propertyLevels = Array.from(
            { length: BOARD_SIZE },
            (_, index) => this.properties.get(index)?.level ?? 0
        ).join("");
        this.state.propertyColors = Array.from(
            { length: BOARD_SIZE },
            (_, index) => this.properties.get(index)?.color.charAt(0) ?? "-"
        ).join("");
    }

    // --------------------------------------------------
    // VERIFICAR SE EXISTE ALGUM POPUP ATIVO
    // --------------------------------------------------

    private isPopupActive(): boolean {
        return (
            this.state.movementAnnouncementPending ||
            this.pendingPropertyOffer !== undefined ||
            this.state.showFirstPlayerMessage ||
            this.state.showExtraRollMessage ||
            this.state.showPrisonMessage
        );
    }

    // --------------------------------------------------
    // INICIAR OU REINICIAR O TEMPO DO TURNO ATUAL
    // --------------------------------------------------

    private startCurrentTurnTimer(sessionId: string) {
        this.turnTimeout?.clear();

        this.state.turnDeadline =
            this.clock.currentTime + TURN_DURATION;

        this.turnTimeout = this.clock.setTimeout(() => {
            if (this.state.status !== "playing") {
                return;
            }

            if (this.state.currentTurn !== sessionId) {
                return;
            }

            const currentPlayer = this.state.players.get(sessionId);

            if (!currentPlayer) {
                return;
            }

            if (!this.state.hasRolled) {
                console.log(
                    `Tempo esgotado! Jogador ${sessionId} perdeu a vez.`
                );

                this.nextTurn();
            }
        }, TURN_DURATION);
    }

    // --------------------------------------------------
    // LIBERAR JOGADOR DA PRISÃO E PERMITIR UMA ROLAGEM NORMAL
    // --------------------------------------------------

    private releasePlayerFromPrison(sessionId: string) {
        const player = this.state.players.get(sessionId);

        if (!player) {
            return;
        }

        this.prisonAttemptDelay?.clear();
        this.prisonAttemptDelay = undefined;

        player.inPrison = false;
        player.prisonAttempts = 0;

        player.extraRollAvailable = false;

        this.state.dice1 = 0;
        this.state.dice2 = 0;

        this.state.lastRollBy = "";

        this.state.hasRolled = false;
        this.state.hasMoved = false;

        this.turnTimeout?.clear();
        this.turnTimeout = undefined;

        this.startCurrentTurnTimer(sessionId);

        console.log("==================================");
        console.log("JOGADOR LIBERADO DA PRISÃO!");
        console.log("JOGADOR:", player.name);
        console.log("SESSION ID:", sessionId);
        console.log("ROLAGEM NORMAL LIBERADA.");
        console.log("==================================");
    }

    // --------------------------------------------------
    // VERIFICAR SE UMA COR É VÁLIDA
    // --------------------------------------------------

    private isValidColor(color: string): color is PlayerColor {
        return this.PLAYER_COLORS.includes(color as PlayerColor);
    }

    // --------------------------------------------------
    // ATRIBUIR COR AO JOGADOR
    // --------------------------------------------------

    private assignPlayerColor(preferredColor: string): PlayerColor {
        const occupiedColors = new Set<string>();

        this.state.players.forEach((existingPlayer) => {
            occupiedColors.add(existingPlayer.color);
        });

        if (
            this.isValidColor(preferredColor) &&
            !occupiedColors.has(preferredColor)
        ) {
            return preferredColor;
        }

        for (const color of this.PLAYER_COLORS) {
            if (!occupiedColors.has(color)) {
                return color;
            }
        }

        return "red";
    }

    // --------------------------------------------------
    // ESCOLHER PRIMEIRO JOGADOR ALEATORIAMENTE
    // --------------------------------------------------

    private chooseRandomFirstPlayer(): string {
        const sessionIds = [...this.state.players.keys()];

        if (sessionIds.length === 0) {
            return "";
        }

        const randomIndex = Math.floor(
            Math.random() * sessionIds.length
        );

        return sessionIds[randomIndex];
    }

    // --------------------------------------------------
    // ATUALIZAR JOGADOR SORTEADO
    // --------------------------------------------------

    private updateFirstPlayerAnnouncement(sessionId: string) {
        const player = this.state.players.get(sessionId);

        if (!player) {
            this.state.firstPlayerSessionId = "";
            this.state.firstPlayerName = "";
            return;
        }

        this.state.firstPlayerSessionId = sessionId;
        this.state.firstPlayerName = player.name;

        console.log("==================================");
        console.log("PRIMEIRO JOGADOR SORTEADO!");
        console.log("JOGADOR:", player.name);
        console.log("SESSION ID:", sessionId);
        console.log("==================================");
    }

    // --------------------------------------------------
    // EXIBIR ANÚNCIO DO PRIMEIRO JOGADOR
    // --------------------------------------------------

    private showFirstPlayerAnnouncement() {
        if (this.state.status !== "playing") {
            return;
        }

        const firstPlayerSessionId = this.chooseRandomFirstPlayer();

        if (firstPlayerSessionId === "") {
            return;
        }

        this.updateFirstPlayerAnnouncement(firstPlayerSessionId);

        this.state.turnDeadline = 0;
        this.state.showFirstPlayerMessage = true;

        console.log(
            "Exibindo anúncio do primeiro jogador por 3 segundos."
        );

        this.firstPlayerMessageDelay?.clear();

        this.firstPlayerMessageDelay = this.clock.setTimeout(() => {
            this.firstPlayerMessageDelay = undefined;

            if (this.state.status !== "playing") {
                return;
            }

            let selectedSessionId = this.state.firstPlayerSessionId;

            if (!this.state.players.has(selectedSessionId)) {
                selectedSessionId = this.chooseRandomFirstPlayer();

                if (selectedSessionId === "") {
                    this.state.showFirstPlayerMessage = false;
                    this.state.firstPlayerSessionId = "";
                    this.state.firstPlayerName = "";
                    return;
                }

                this.updateFirstPlayerAnnouncement(selectedSessionId);
            }

            this.state.showFirstPlayerMessage = false;

            console.log(
                "Anúncio encerrado! Liberando o primeiro turno."
            );

            this.nextTurn(selectedSessionId);
        }, FIRST_PLAYER_MESSAGE_DURATION);
    }

 
    // --------------------------------------------------
    // POPUP: TRÊS DUPLAS CONSECUTIVAS
    // --------------------------------------------------

    private showTripleDoublesAnnouncement(sessionId: string) {
        const player = this.state.players.get(sessionId);
        if (!player || this.state.currentTurn !== sessionId) return;

        this.prisonMessageDelay?.clear();
        this.turnTimeout?.clear();
        this.turnTimeout = undefined;

        this.state.turnDeadline = 0;
        this.state.hasMoved = true;
        this.state.movementAnnouncementPending = true;
        player.extraRollAvailable = false;

        const stillTheirTurn = () =>
            this.state.status === "playing" &&
            this.state.currentTurn === sessionId &&
            this.state.players.get(sessionId) === player;

        this.prisonMessageDelay = this.clock.setTimeout(() => {
            this.prisonMessageDelay = undefined;
            if (!stillTheirTurn()) return;

            this.state.prisonPlayerSessionId = sessionId;
            this.state.prisonPlayerName = player.name;
            this.state.prisonMessageReason = "triple_doubles";
            this.state.showPrisonMessage = true;

            this.prisonMessageDelay = this.clock.setTimeout(() => {
                this.prisonMessageDelay = undefined;
                if (!stillTheirTurn()) return;

                this.state.showPrisonMessage = false;
                this.state.prisonPlayerSessionId = "";
                this.state.prisonPlayerName = "";
                this.state.prisonMessageReason = "";

                const previousPosition = player.position;
                player.prisonReturnBackward = previousPosition > PRISON_CELL;
                player.position = PRISON_CELL;
                player.lastCellType = this.board[PRISON_CELL].type;
                player.lastCellName = this.board[PRISON_CELL].name;
                player.prisonAttempts = 0;

                if (previousPosition === PRISON_CELL) {
                    player.inPrison = true;
                    this.nextTurn();
                    return;
                }

                this.queueMovementAnnouncement(sessionId, "triple_prison");
            }, TRIPLE_DOUBLES_MESSAGE_DURATION);
        }, 2_000);
    }


 
    // --------------------------------------------------
    // EXIBIR ANÚNCIO DE PRISÃO
    // --------------------------------------------------

    private showPrisonAnnouncement(sessionId: string) {

        const player = this.state.players.get(sessionId);

        if (!player) {
            return;
        }

        this.prisonMessageDelay?.clear();

        this.turnTimeout?.clear();
        this.turnTimeout = undefined;

        this.state.turnDeadline = 0;

        // --------------------------------------------------
        // FINALIZAR RESULTADO E ATIVAR PRISÃO
        // --------------------------------------------------

        player.inPrison = true;

        this.state.hasRolled = false;
        this.state.lastRollBy = "";

        // Os valores dos dados não são apagados aqui.
        // O próximo turno já possui sua própria limpeza.

        this.state.prisonPlayerSessionId = sessionId;
        this.state.prisonPlayerName = player.name;
        this.state.showPrisonMessage = true;

        console.log("==================================");
        console.log("JOGADOR CAIU NA PRISÃO!");
        console.log("JOGADOR:", player.name);
        console.log("SESSION ID:", sessionId);
        console.log("==================================");

        this.prisonMessageDelay = this.clock.setTimeout(() => {

            this.prisonMessageDelay = undefined;

            if (this.state.status !== "playing") {
                return;
            }

            this.state.showPrisonMessage = false;
            this.state.prisonPlayerName = "";
            this.state.prisonPlayerSessionId = "";

            console.log(
                "Anúncio de prisão encerrado. Encerrando o turno do jogador."
            );

            if (
                this.state.currentTurn === sessionId &&
                this.state.players.has(sessionId)
            ) {
                this.nextTurn();
            }

        }, PRISON_MESSAGE_DURATION);
    }


    // --------------------------------------------------
    // INICIAR PRAZO DA ROLAGEM EXTRA
    // --------------------------------------------------

    private startExtraRollTimer(sessionId: string) {
        if (this.state.status !== "playing") {
            return;
        }

        if (this.state.currentTurn !== sessionId) {
            return;
        }

        const player = this.state.players.get(sessionId);

        if (!player || !player.extraRollAvailable) {
            return;
        }

        this.turnTimeout?.clear();

        this.state.turnDeadline =
            this.clock.currentTime + TURN_DURATION;

        this.turnTimeout = this.clock.setTimeout(() => {
            if (this.state.status !== "playing") {
                return;
            }

            if (this.state.currentTurn !== sessionId) {
                return;
            }

            const currentPlayer = this.state.players.get(sessionId);

            if (
                currentPlayer?.extraRollAvailable &&
                !this.state.hasRolled
            ) {
                console.log(
                    `Tempo esgotado! Jogador ${sessionId} perdeu a rolagem extra.`
                );

                this.nextTurn();
            }
        }, TURN_DURATION);
    }


 

    // --------------------------------------------------
    // EXIBIR ANÚNCIO DA ROLAGEM EXTRA
    // --------------------------------------------------

    private showExtraRollAnnouncement(
        sessionId: string,
        reason: ExtraRollReason
    ) {

        const player = this.state.players.get(sessionId);

        if (!player) {
            return;
        }

        this.extraRollMessageDelay?.clear();

        this.turnTimeout?.clear();
        this.turnTimeout = undefined;

        this.state.turnDeadline = 0;

        // --------------------------------------------------
        // FINALIZAR ROLAGEM ANTERIOR APÓS A CHEGADA
        // --------------------------------------------------

        this.state.hasRolled = false;
        this.state.lastRollBy = "";

        // Preservar dice1 e dice2 para o popup de duplas.
        // Somente uma nova rolagem substituirá esses valores.

        this.state.extraRollPlayerSessionId = sessionId;
        this.state.extraRollPlayerName = player.name;
        this.state.extraRollReason = reason;
        this.state.showExtraRollMessage = true;

        console.log("==================================");
        console.log("ROLAGEM EXTRA CONCEDIDA!");
        console.log("JOGADOR:", player.name);
        console.log("SESSION ID:", sessionId);
        console.log(
            "MOTIVO:",
            reason === "start" ? "CASA INICIAL" : "DUPLAS"
        );
        console.log("==================================");

        this.extraRollMessageDelay = this.clock.setTimeout(() => {

            this.extraRollMessageDelay = undefined;

            if (this.state.status !== "playing") {
                return;
            }

            this.state.showExtraRollMessage = false;
            this.state.extraRollPlayerName = "";
            this.state.extraRollPlayerSessionId = "";
            this.state.extraRollReason = "";

            console.log(
                "Popup da rolagem extra encerrado. Liberando a partida."
            );

            this.startExtraRollTimer(sessionId);

        }, EXTRA_ROLL_MESSAGE_DURATION);
    }




    // --------------------------------------------------
    // GERAR CÓDIGO DE 6 CARACTERES
    // --------------------------------------------------

    private generateCode(): string {
        let code = "";

        for (let i = 0; i < 6; i++) {
            const index = Math.floor(
                Math.random() * this.CODE_CHARACTERS.length
            );

            code += this.CODE_CHARACTERS[index];
        }

        return code;
    }

    // --------------------------------------------------
    // GARANTIR CÓDIGO ÚNICO
    // --------------------------------------------------

    private async generateRoomCode(): Promise<string> {
        const existingCodes = await this.presence.smembers(
            this.CODE_CHANNEL
        );

        let code = "";

        do {
            code = this.generateCode();
        } while (existingCodes.includes(code));

        await this.presence.sadd(this.CODE_CHANNEL, code);

        return code;
    }

    // --------------------------------------------------
    // CANCELAR CONTAGEM AUTOMÁTICA
    // --------------------------------------------------

    private clearAutoStartCountdown() {
        this.autoStartInterval?.clear();
        this.autoStartInterval = undefined;

        this.state.autoStartCountdown = 0;
    }

    // --------------------------------------------------
    // REINICIAR CONTAGEM AUTOMÁTICA
    // --------------------------------------------------

    private resetAutoStartCountdown() {
        if (this.mode !== "public") {
            this.clearAutoStartCountdown();
            return;
        }

        if (this.state.status !== "waiting") {
            this.clearAutoStartCountdown();
            return;
        }

        this.clearAutoStartCountdown();

        if (this.state.players.size < 2) {
            return;
        }

        this.state.autoStartCountdown = AUTO_START_DURATION;

        console.log(
            `Contagem automática iniciada: ${this.roomId} (${AUTO_START_DURATION}s)`
        );

        this.autoStartInterval = this.clock.setInterval(() => {
            if (this.state.status !== "waiting") {
                this.clearAutoStartCountdown();
                return;
            }

            if (this.state.players.size < 2) {
                this.clearAutoStartCountdown();
                return;
            }

            this.state.autoStartCountdown--;

            console.log(
                `Sala ${this.roomId}: ${this.state.autoStartCountdown}s`
            );

            if (this.state.autoStartCountdown <= 0) {
                this.clearAutoStartCountdown();
                this.startGame();
            }
        }, 1000);
    }

    // --------------------------------------------------
    // INICIAR PARTIDA
    // --------------------------------------------------

    private startGame() {
        if (this.state.status !== "waiting") {
            return;
        }

        if (this.state.players.size < 2) {
            return;
        }

        this.clearAutoStartCountdown();

        this.randomizeSpecialCities();
        this.broadcastBoard();

        this.state.status = "playing";

        this.state.currentTurn = "";
        this.state.turnDeadline = 0;
        this.state.turnCount = 0;

        this.state.hasRolled = false;
        this.state.hasMoved = false;

        this.state.dice1 = 0;
        this.state.dice2 = 0;
        this.state.lastRollBy = "";

        this.pendingMovementAnnouncement = undefined;
        this.state.movementAnnouncementPending = false;

        this.state.showFirstPlayerMessage = false;
        this.state.firstPlayerSessionId = "";
        this.state.firstPlayerName = "";

        this.state.showExtraRollMessage = false;
        this.state.extraRollPlayerName = "";
        this.state.extraRollPlayerSessionId = "";
        this.state.extraRollReason = "";

        this.state.showPrisonMessage = false;
        this.state.prisonPlayerName = "";
        this.state.prisonPlayerSessionId = "";

        this.playersResetForNewGame();

        void this.atualizarAvataresSalaPublica().catch(console.error);

        this.lock();

        console.log("Partida iniciada:", this.roomId);
        console.log("Aguardando 3 segundos para iniciar o anúncio...");

        this.startDelay?.clear();

        this.startDelay = this.clock.setTimeout(() => {
            this.startDelay = undefined;

            if (this.state.status !== "playing") {
                return;
            }

            console.log("Animação concluída! Sorteando primeiro jogador.");

            this.showFirstPlayerAnnouncement();
        }, GAME_START_DELAY);
    }

    // --------------------------------------------------
    // REINICIAR ESTADOS DOS JOGADORES
    // --------------------------------------------------

    private playersResetForNewGame() {

        this.state.players.forEach((player) => {

            player.extraRollAvailable = false;

            player.consecutiveDoubles = 0;
            player.prisonReturnBackward = false;

            player.inPrison = false;
            player.prisonAttempts = 0;

            player.debtsAvailable = 1;
        });
    }


    messages = {
        property_decision: (client: Client, data: { offerId?: number; level?: number }) => {
            this.resolvePropertyOffer(client, data);
        },

        select_color: (client: Client, data: any) => {
            if (this.state.status !== "waiting") {
                client.send(
                    "color_error",
                    "Não é possível trocar de cor depois que a partida começou."
                );
                return;
            }

            const player = this.state.players.get(client.sessionId);

            if (!player) {
                return;
            }

            const requestedColor = String(data?.color ?? "");

            if (!this.isValidColor(requestedColor)) {
                client.send("color_error", "Cor inválida.");
                return;
            }

            const occupied = [...this.state.players.keys()].some(
                sessionId => {
                    if (sessionId === client.sessionId) {
                        return false;
                    }

                    const otherPlayer = this.state.players.get(sessionId);

                    return otherPlayer?.color === requestedColor;
                }
            );

            if (occupied) {
                client.send(
                    "color_error",
                    "Essa cor já está sendo utilizada por outro jogador."
                );
                return;
            }

            player.color = requestedColor;

            console.log(
                `${player.name} escolheu a cor: ${requestedColor}`
            );
        },

        start: (client: Client) => {
            if (this.state.status !== "waiting") {
                client.send("start_error", "A partida já começou.");
                return;
            }

            if (this.mode !== "private") {
                client.send(
                    "start_error",
                    "Partidas públicas começam automaticamente."
                );
                return;
            }

            if (client.sessionId !== this.state.hostSessionId) {
                client.send(
                    "start_error",
                    "Somente o anfitrião pode iniciar."
                );
                return;
            }

            if (this.state.players.size < 2) {
                client.send(
                    "start_error",
                    "São necessários pelo menos 2 jogadores."
                );
                return;
            }

            this.startGame();
        },

        // --------------------------------------------------
        // ENVIAR TABULEIRO
        // --------------------------------------------------

        get_board: (client: Client) => {
            const boardData = this.board.map((cell, index) => ({
                position: index,
                name: cell.name,
                type: cell.type,
                spriteIndex: cell.spriteIndex
            }));

            client.send("board_data", JSON.stringify(boardData));

            console.log(
                `Tabuleiro enviado para ${client.sessionId}: ${boardData.length} casas.`
            );
        },

        // --------------------------------------------------
        // CONFIRMAR CHEGADA DA ANIMAÇÃO DE MOVIMENTO
        // --------------------------------------------------

        movement_arrived: (client: Client) => {
            const pending = this.pendingMovementAnnouncement;

            if (!pending) {
                return;
            }

            if (!this.state.players.has(client.sessionId)) {
                return;
            }

            pending.arrivedClients.add(client.sessionId);

            console.log(
                `Chegada confirmada: ${client.sessionId} (${pending.arrivedClients.size}/${this.clients.length})`
            );

            this.finishMovementAnnouncementIfReady();
        },



        // --------------------------------------------------
        // ROLAR DADOS NORMALMENTE
        // --------------------------------------------------

        roll_dice: (client: Client) => {

            if (this.state.status !== "playing") {

                client.send(
                    "action_error",
                    "A partida ainda não começou."
                );

                return;
            }

            if (this.isPopupActive()) {
                return;
            }

            if (this.state.currentTurn !== client.sessionId) {

                client.send(
                    "action_error",
                    "Não é seu turno."
                );

                return;
            }

            const player = this.state.players.get(
                client.sessionId
            );

            if (!player) {
                return;
            }

            if (player.inPrison) {

                client.send(
                    "action_error",
                    "Você precisa resolver sua situação na prisão primeiro."
                );

                return;
            }

            if (this.state.hasRolled) {

                client.send(
                    "action_error",
                    "Você já rolou os dados nesta rodada."
                );

                return;
            }

            if (
                this.state.hasMoved &&
                !player.extraRollAvailable
            ) {

                client.send(
                    "action_error",
                    "Você já movimentou nesta rodada."
                );

                return;
            }

            // --------------------------------------------------
            // ROLAR DADOS
            // --------------------------------------------------

            const dice1 = randomInt(1, 7);
            const dice2 = randomInt(1, 7);

            const rolledDoubles = dice1 === dice2;

            this.state.dice1 = dice1;
            this.state.dice2 = dice2;

            this.state.lastRollBy = client.sessionId;
            this.state.hasRolled = true;

            player.extraRollAvailable = false;
            player.prisonReturnBackward = false;

            this.state.hasMoved = false;

            // --------------------------------------------------
            // CONTAR DUPLAS CONSECUTIVAS
            // --------------------------------------------------

            if (rolledDoubles) {

                player.consecutiveDoubles++;

            } else {

                player.consecutiveDoubles = 0;
            }

            console.log(
                `${player.name}: ${dice1} + ${dice2}`
            );

            console.log(
                `Duplas consecutivas: ${player.consecutiveDoubles}`
            );

            // --------------------------------------------------
            // TERCEIRA DUPLA: PRISÃO
            // --------------------------------------------------
            if (player.consecutiveDoubles >= 3) {
                player.consecutiveDoubles = 0;
                this.showTripleDoublesAnnouncement(client.sessionId);
                return;
            }
        },

        // --------------------------------------------------
        // TENTAR SAIR DA PRISÃO COM DUPLAS
        // --------------------------------------------------

        prison_try_doubles: (client: Client) => {
            if (this.state.status !== "playing") {
                return;
            }

            if (this.isPopupActive() || this.prisonAttemptDelay) {
                return;
            }

            if (this.state.currentTurn !== client.sessionId) {
                client.send("action_error", "Não é seu turno.");
                return;
            }

            const player = this.state.players.get(client.sessionId);

            if (!player || !player.inPrison) {
                client.send(
                    "action_error",
                    "Você não está na prisão."
                );
                return;
            }

            if (this.state.hasRolled || this.state.hasMoved) {
                client.send(
                    "action_error",
                    "Não é possível tentar sair da prisão agora."
                );
                return;
            }

            const dice1 = randomInt(1, 7);
            const dice2 = randomInt(1, 7);

            const rolledDoubles = dice1 === dice2;

            player.prisonAttempts++;

            // Os dados são compartilhados com o cliente para exibição.
            // O jogador continua preso durante esse período.
            this.state.dice1 = dice1;
            this.state.dice2 = dice2;
            this.state.lastRollBy = client.sessionId;
            this.state.hasRolled = true;
            this.state.hasMoved = false;

            // Pausar o limite do turno enquanto o resultado aparece.
            this.turnTimeout?.clear();
            this.turnTimeout = undefined;
            this.state.turnDeadline = 0;

            console.log("==================================");
            console.log("TENTATIVA DE SAIR DA PRISÃO");
            console.log("JOGADOR:", player.name);
            console.log(`DADOS: ${dice1} + ${dice2}`);
            console.log("DUPLAS:", rolledDoubles);
            console.log(
                `TENTATIVA: ${player.prisonAttempts}/${MAX_PRISON_ATTEMPTS}`
            );
            console.log("==================================");

            // Aguardar a HUD exibir os dados e o resultado.
            this.prisonAttemptDelay?.clear();

            this.prisonAttemptDelay = this.clock.setTimeout(() => {
                this.prisonAttemptDelay = undefined;

                if (this.state.status !== "playing") {
                    return;
                }

                if (this.state.currentTurn !== client.sessionId) {
                    return;
                }

                const currentPlayer = this.state.players.get(client.sessionId);

                if (!currentPlayer || !currentPlayer.inPrison) {
                    return;
                }

                // Conseguiu duplas: liberar e permitir uma rolagem normal.
                if (rolledDoubles) {
                    console.log(
                        `${currentPlayer.name} conseguiu duplas e saiu da prisão.`
                    );

                    this.releasePlayerFromPrison(client.sessionId);
                    return;
                }

                // Terceira tentativa: libertar automaticamente.
                if (currentPlayer.prisonAttempts >= MAX_PRISON_ATTEMPTS) {
                    console.log(
                        `${currentPlayer.name} atingiu o limite de tentativas e foi liberado automaticamente.`
                    );

                    this.releasePlayerFromPrison(client.sessionId);
                    return;
                }

                // Falhou: informar e encerrar o turno.
                client.send(
                    "prison_attempt_failed",
                    {
                        attempts: currentPlayer.prisonAttempts,
                        maxAttempts: MAX_PRISON_ATTEMPTS
                    }
                );

                console.log(
                    `${currentPlayer.name} não conseguiu duplas. A próxima tentativa será no próximo turno.`
                );

                this.nextTurn();
            }, PRISON_ATTEMPT_RESULT_DURATION);
        },

        // --------------------------------------------------
        // PAGAR PARA SAIR DA PRISÃO
        // --------------------------------------------------

        prison_pay: (client: Client) => {
            if (this.state.status !== "playing") {
                return;
            }

            if (this.isPopupActive()) {
                return;
            }

            if (this.prisonAttemptDelay) {
                return;
            }

            if (this.state.currentTurn !== client.sessionId) {
                client.send("action_error", "Não é seu turno.");
                return;
            }

            const player = this.state.players.get(client.sessionId);

            if (!player || !player.inPrison) {
                client.send(
                    "action_error",
                    "Você não está na prisão."
                );
                return;
            }

            if (player.money < PRISON_ESCAPE_COST) {
                client.send(
                    "action_error",
                    "Você não possui dinheiro suficiente para pagar a saída da prisão."
                );
                return;
            }

            player.money -= PRISON_ESCAPE_COST;

            console.log("==================================");
            console.log("JOGADOR PAGOU PARA SAIR DA PRISÃO");
            console.log("JOGADOR:", player.name);
            console.log("VALOR PAGO:", PRISON_ESCAPE_COST);
            console.log("DINHEIRO RESTANTE:", player.money);
            console.log("==================================");

            this.releasePlayerFromPrison(client.sessionId);
        },

        // --------------------------------------------------
        // USAR DÍVIDA PARA SAIR DA PRISÃO
        // --------------------------------------------------

        prison_use_debt: (client: Client) => {
            if (this.state.status !== "playing") {
                return;
            }

            if (this.isPopupActive()) {
                return;
            }

            if (this.prisonAttemptDelay) {
                return;
            }

            if (this.state.currentTurn !== client.sessionId) {
                client.send("action_error", "Não é seu turno.");
                return;
            }

            const player = this.state.players.get(client.sessionId);

            if (!player || !player.inPrison) {
                client.send(
                    "action_error",
                    "Você não está na prisão."
                );
                return;
            }

            if (player.debtsAvailable <= 0) {
                client.send(
                    "action_error",
                    "Você não possui dívidas disponíveis."
                );
                return;
            }

            player.debtsAvailable--;

            console.log("==================================");
            console.log("JOGADOR USOU UMA DÍVIDA PARA SAIR DA PRISÃO");
            console.log("JOGADOR:", player.name);
            console.log(
                "DÍVIDAS RESTANTES:",
                player.debtsAvailable
            );
            console.log("==================================");

            this.releasePlayerFromPrison(client.sessionId);
        },


        // --------------------------------------------------
        // MOVIMENTAR JOGADOR
        // --------------------------------------------------

        move: (client: Client) => {

            if (this.state.status !== "playing") {
                return;
            }

            if (this.isPopupActive()) {
                return;
            }

            if (this.state.currentTurn !== client.sessionId) {
                return;
            }

            const player = this.state.players.get(
                client.sessionId
            );

            if (!player) {
                return;
            }

            if (player.inPrison) {

                client.send(
                    "action_error",
                    "Você precisa sair da prisão antes de movimentar."
                );

                return;
            }

            if (
                !this.state.hasRolled ||
                this.state.lastRollBy !== client.sessionId
            ) {

                client.send(
                    "action_error",
                    "Você precisa rolar os dados primeiro."
                );

                return;
            }

            if (this.state.hasMoved) {

                client.send(
                    "action_error",
                    "Você já movimentou nesta rodada."
                );

                return;
            }

            const dice1 = this.state.dice1;
            const dice2 = this.state.dice2;

            const rolledDoubles = dice1 === dice2;

            const steps = dice1 + dice2;

            const startingPosition = player.position;
            const newPosition = startingPosition + steps;

            const completedLaps = Math.floor(
                newPosition / BOARD_SIZE
            );

            const landedPosition = newPosition % BOARD_SIZE;

            player.position = landedPosition;
            player.laps += completedLaps;

            const landedCell = this.board[landedPosition];

            player.lastCellType = landedCell.type;
            player.lastCellName = landedCell.name;

            this.state.hasMoved = true;

            console.log(
                `${player.name} avançou ${steps} casas. Posição: ${player.position}`
            );

            console.log(
                `${player.name} caiu na casa ${player.position}: ${landedCell.name} (${landedCell.type})`
            );

            console.log(
                `Dados: ${dice1} + ${dice2} | Duplas: ${rolledDoubles}`
            );

            // --------------------------------------------------
            // RECOMPENSA POR COMPLETAR VOLTAS
            // --------------------------------------------------

            if (completedLaps > 0) {

                console.log(
                    `${player.name} completou ${completedLaps} volta(s). Total: ${player.laps}`
                );

                const totalMoneyReward =
                    START_CELL_MONEY_REWARD * completedLaps;

                player.money += totalMoneyReward;

                console.log(
                    `${player.name} recebeu $${totalMoneyReward.toLocaleString("pt-BR")} por completar ${completedLaps} volta(s).`
                );
            }

            // --------------------------------------------------
            // VERIFICAR SE CAIU NA PRISÃO
            // --------------------------------------------------

            const landedInPrison =
                landedCell.name === "Prisão" &&
                landedCell.type === "island";

            if (landedInPrison) {

                // A prisão será ativada após a chegada.
                // Enquanto caminha, manter a exibição
                // do resultado dos dados.

                player.prisonAttempts = 0;
                player.extraRollAvailable = false;

                this.state.hasMoved = true;

                // Não zerar hasRolled nem lastRollBy aqui.

                console.log(
                    `${player.name} foi enviado para a prisão. O turno será encerrado após o anúncio.`
                );

                this.queueMovementAnnouncement(
                    client.sessionId,
                    "prison"
                );

                return;
            }

            // --------------------------------------------------
            // CASA INICIAL
            // --------------------------------------------------

            const landedExactlyOnStart =
                landedPosition === 0 &&
                landedCell.type === "start" &&
                landedCell.name === "Início";

            const receivesStartExtraRoll =
                landedExactlyOnStart &&
                completedLaps > 0 &&
                player.laps >= 1;

            let extraRollReason: ExtraRollReason | undefined;

            if (receivesStartExtraRoll) {

                extraRollReason = "start";

            } else if (rolledDoubles) {

                extraRollReason = "doubles";
            }

            const canReceiveExtraRoll =
                extraRollReason !== undefined;

            console.log(
                `[VERIFICAÇÃO ROLAGEM EXTRA] ${player.name} | ` +
                `posição inicial: ${startingPosition} | ` +
                `dados: ${dice1} + ${dice2} | ` +
                `duplas: ${rolledDoubles} | ` +
                `posição final: ${landedPosition} | ` +
                `voltas: ${player.laps} | ` +
                `terminou no início: ${receivesStartExtraRoll} | ` +
                `motivo: ${extraRollReason ?? "nenhum"} | ` +
                `recebe extra: ${canReceiveExtraRoll}`
            );

            // --------------------------------------------------
            // ROLAGEM EXTRA
            // --------------------------------------------------

            if (canReceiveExtraRoll && extraRollReason) {

                player.extraRollAvailable = true;

                this.state.hasMoved = true;

                // Preservar hasRolled e lastRollBy
                // até a chegada do personagem.
                //
                // Isso mantém o resultado visível
                // para todos os clientes.

                console.log(
                    `${player.name} recebeu uma rolagem extra pelo motivo: ${extraRollReason}.`
                );

                this.queueMovementAnnouncement(
                    client.sessionId,
                    "extra",
                    extraRollReason
                );

            } else {

                // --------------------------------------------------
                // MOVIMENTO NORMAL
                // --------------------------------------------------

                // Mesmo sem popup, aguardar a animação
                // antes de liberar as ações da HUD.

                this.queueMovementAnnouncement(
                    client.sessionId,
                    "none"
                );
            }
        },


        // --------------------------------------------------
        // ENCERRAR TURNO
        // --------------------------------------------------

        end_turn: (client: Client) => {

            const player = this.state.players.get(client.sessionId);

            console.log("==================================");
            console.log("[END_TURN] SOLICITACAO RECEBIDA");
            console.log("[END_TURN] Cliente:", client.sessionId);
            console.log("[END_TURN] Jogador:", player?.name ?? "Nao encontrado");
            console.log("[END_TURN] Status:", this.state.status);
            console.log("[END_TURN] Turno atual:", this.state.currentTurn);
            console.log("[END_TURN] HasRolled:", this.state.hasRolled);
            console.log("[END_TURN] HasMoved:", this.state.hasMoved);
            console.log("[END_TURN] Primeiro jogador popup:", this.state.showFirstPlayerMessage);
            console.log("[END_TURN] Rolagem extra popup:", this.state.showExtraRollMessage);
            console.log("[END_TURN] Prisao popup:", this.state.showPrisonMessage);
            console.log("[END_TURN] Preso:", player?.inPrison);
            console.log("[END_TURN] Rolagem extra:", player?.extraRollAvailable);
            console.log("[END_TURN] Jogadores na sala:", this.state.players.size);

            // --------------------------------------------------
            // VERIFICAR PARTIDA
            // --------------------------------------------------

            if (this.state.status !== "playing") {

                console.log("[END_TURN] BLOQUEADO: partida nao esta em andamento.");

                client.send(
                    "action_error",
                    "A partida nao esta em andamento."
                );

                return;
            }

            // --------------------------------------------------
            // VERIFICAR POPUPS
            // --------------------------------------------------

            if (this.isPopupActive()) {

                console.log("[END_TURN] BLOQUEADO: popup ativo no servidor.");

                client.send(
                    "action_error",
                    "Aguarde o encerramento do popup."
                );

                return;
            }

            // --------------------------------------------------
            // VERIFICAR JOGADOR
            // --------------------------------------------------

            if (!player) {

                console.log("[END_TURN] BLOQUEADO: jogador nao encontrado.");

                client.send(
                    "action_error",
                    "Jogador nao encontrado."
                );

                return;
            }

            // --------------------------------------------------
            // VERIFICAR TURNO
            // --------------------------------------------------

            if (this.state.currentTurn !== client.sessionId) {

                console.log("[END_TURN] BLOQUEADO: nao e o turno deste cliente.");

                client.send(
                    "action_error",
                    "Nao e seu turno."
                );

                return;
            }

            // --------------------------------------------------
            // VERIFICAR MOVIMENTO
            // --------------------------------------------------

            if (!this.state.hasMoved) {

                console.log("[END_TURN] BLOQUEADO: movimento nao concluido.");

                client.send(
                    "action_error",
                    "Voce precisa movimentar antes de encerrar o turno."
                );

                return;
            }

            // --------------------------------------------------
            // VERIFICAR PRISAO
            // --------------------------------------------------

            if (player.inPrison) {

                console.log("[END_TURN] BLOQUEADO: jogador esta preso.");

                client.send(
                    "action_error",
                    "Voce ainda esta na prisao."
                );

                return;
            }

            // --------------------------------------------------
            // VERIFICAR ROLAGEM EXTRA
            // --------------------------------------------------

            if (player.extraRollAvailable) {

                console.log("[END_TURN] BLOQUEADO: rolagem extra pendente.");

                client.send(
                    "action_error",
                    "Utilize sua rolagem extra antes de encerrar o turno."
                );

                return;
            }

            // --------------------------------------------------
            // ENCERRAR TURNO
            // --------------------------------------------------

            console.log("[END_TURN] AUTORIZADO!");
            console.log("[END_TURN] Encerrando turno de:", player.name);

            const previousTurn = this.state.currentTurn;

            this.nextTurn();

            console.log("[END_TURN] Turno anterior:", previousTurn);
            console.log("[END_TURN] Novo turno:", this.state.currentTurn);
            console.log("==================================");
        },


        play: (client: Client) => {
            if (this.state.status !== "playing") {
                return;
            }

            if (this.isPopupActive()) {
                return;
            }

            if (this.state.currentTurn !== client.sessionId) {
                return;
            }

            const player = this.state.players.get(client.sessionId);

            if (!player) {
                return;
            }

            if (player.inPrison) {
                return;
            }

            player.score++;
            this.nextTurn();
        },
    };

    // --------------------------------------------------
    // STEAM IDS DOS JOGADORES NA LISTA PUBLICA
    // --------------------------------------------------

    private async atualizarAvataresSalaPublica() {
        if (this.mode !== "public") return;

        const steamIds: string[] = [];

        for (const sessionId of this.playerJoinOrder) {
            const player = this.state.players.get(sessionId);
            if (!player) continue;

            const steamId = String(player.steamId ?? "").trim();
            if (/^\d{17}$/.test(steamId)) {
                steamIds.push(steamId);
            }
        }

        await this.setMetadata({
            mode: this.mode,
            status: this.state.status,
            steamId0: steamIds[0] ?? "",
            steamId1: steamIds[1] ?? "",
            steamId2: steamIds[2] ?? "",
            steamId3: steamIds[3] ?? ""
        });

        console.log(
            "[PUBLIC AVATARS] Sala:", this.roomId,
            "| Jogadores:", this.state.players.size,
            "| Steam IDs:", steamIds
        );
    }

    // --------------------------------------------------
    // CRIAÇÃO DA SALA
    // --------------------------------------------------

    async onCreate(options: any) {
        this.roomId = await this.generateRoomCode();

        this.mode = options.mode === "private" ? "private" : "public";

        this.state.status = "waiting";
        this.state.autoStartCountdown = 0;

        this.state.movementAnnouncementPending = false;
        this.pendingMovementAnnouncement = undefined;

        this.state.showFirstPlayerMessage = false;
        this.state.firstPlayerSessionId = "";
        this.state.firstPlayerName = "";

        this.state.showExtraRollMessage = false;
        this.state.extraRollPlayerName = "";
        this.state.extraRollPlayerSessionId = "";
        this.state.extraRollReason = "";

        this.state.showPrisonMessage = false;
        this.state.prisonPlayerName = "";
        this.state.prisonPlayerSessionId = "";

        await this.setMatchmaking({
            metadata: {
                mode: this.mode,
                status: this.state.status,
                steamId0: "",
                steamId1: "",
                steamId2: "",
                steamId3: ""
            },
            private: this.mode === "private"
        });

        console.log("==================================");
        console.log("SALA CRIADA:", this.roomId);
        console.log("MODO:", this.mode);
        console.log("PRIVADA:", this.mode === "private");
        console.log(
            "LISTAGEM:",
            this.mode === "public" ? "PUBLICA" : "OCULTA"
        );
        console.log("==================================");

        console.log("Tabuleiro carregado:", this.board.length, "casas.");

        if (this.board.length !== BOARD_SIZE) {
            throw new Error(
                `Tabuleiro inválido: esperado ${BOARD_SIZE}, encontrado ${this.board.length}.`
            );
        }
    }

    // --------------------------------------------------
    // AUTENTICAÇÃO
    // --------------------------------------------------

    
    // --------------------------------------------------
    // AUTENTICAÇÃO
    // --------------------------------------------------

    onAuth(client: Client, options: any) {
        if (options?.mode === "public" && this.mode === "private") {
            throw new ServerError(404, `room "${this.roomId}" not found`);
        }

        if (this.state.status !== "waiting") {
            throw new ServerError(409, "Esta partida já começou.");
        }

        if (options?.mode !== this.mode) {
            throw new ServerError(
                403,
                "Esta sala não pertence a essa modalidade de partida."
            );
        }

        // --------------------------------------------------
        // VALIDAR NOME STEAM
        // --------------------------------------------------

        if (
            typeof options?.playerName !== "string"
        ) {
            throw new ServerError(400, "Nome Steam inválido.");
        }

        const playerName = String(options.playerName).trim();

        if (playerName.length === 0 || playerName.length > 32) {
            throw new ServerError(
                400,
                "O nome Steam deve possuir entre 1 e 32 caracteres."
            );
        }

        // --------------------------------------------------
        // VALIDAR STEAM ID
        // --------------------------------------------------

        const steamId = String(options?.steamId ?? "").trim();

        if (!/^\d{17}$/.test(steamId)) {
            throw new ServerError(
                400,
                "Steam ID inválido ou não recebido."
            );
        }

        // --------------------------------------------------
        // VALIDAR PERSONAGEM
        // --------------------------------------------------

        const selectedCharacter = Number(
            options?.selectedCharacter ?? 0
        );

        const validCharacter =
            Number.isInteger(selectedCharacter) &&
            selectedCharacter >= 0 &&
            selectedCharacter <= 3;

        if (!validCharacter) {
            throw new ServerError(400, "Personagem inválido.");
        }

        // --------------------------------------------------
        // VALIDAR COR
        // --------------------------------------------------

        const preferredColor =
            typeof options?.selectedColor === "string" &&
            this.isValidColor(options.selectedColor)
                ? options.selectedColor
                : "red";

        return {
            playerName,
            steamId,
            preferredColor,
            selectedCharacter
        };
    }


    // --------------------------------------------------
    // ENTRADA DO JOGADOR
    // --------------------------------------------------

        
    // --------------------------------------------------
    // ENTRADA DO JOGADOR
    // --------------------------------------------------

    onJoin(client: Client, options: any, auth: any) {

        const player = new Player();

        // Identidade Steam.
        player.name = auth.playerName;
        player.steamId = auth.steamId;

        player.money = INITIAL_PLAYER_MONEY;
        player.character = auth.selectedCharacter ?? 0;

        player.position = 0;
        player.laps = 0;
        player.extraRollAvailable = false;

        player.inPrison = false;
        player.prisonAttempts = 0;
        player.debtsAvailable = 1;

        player.lastCellType = this.board[0].type;
        player.lastCellName = this.board[0].name;

        player.color = this.assignPlayerColor(
            auth.preferredColor ?? "red"
        );

        this.state.players.set(client.sessionId, player);

        this.playerJoinOrder.push(client.sessionId);

        void this.atualizarAvataresSalaPublica().catch(console.error);

        if (this.state.hostSessionId === "") {
            this.state.hostSessionId = client.sessionId;
        }

        console.log("==================================");
        console.log(`${player.name} entrou na sala ${this.roomId}!`);
        console.log("STEAM ID:", player.steamId);
        console.log("SESSION ID:", client.sessionId);
        console.log("Cor atribuída:", player.color);
        console.log("Personagem escolhido:", player.character);
        console.log("Dinheiro inicial:", player.money);
        console.log("Dívidas disponíveis:", player.debtsAvailable);

        console.log(
            "Ordem de entrada:",
            this.playerJoinOrder.join(" -> ")
        );

        console.log("==================================");

        this.resetAutoStartCountdown();
    }

    // --------------------------------------------------
    // SAÍDA DO JOGADOR
    // --------------------------------------------------

    onLeave(client: Client, code: CloseCode) {
        console.log(client.sessionId, "saiu da sala!", code);

        const wasTheirTurn =
            this.state.currentTurn === client.sessionId;

        const wasHost =
            this.state.hostSessionId === client.sessionId;

        const wasSelectedFirstPlayer =
            this.state.firstPlayerSessionId === client.sessionId;

        const wasExtraRollPlayer =
            this.state.extraRollPlayerSessionId === client.sessionId;

        const wasPrisonMessagePlayer =
            this.state.prisonPlayerSessionId === client.sessionId;

        this.state.players.delete(client.sessionId);

        if (this.pendingPropertyOffer?.sessionId === client.sessionId) {
            this.closePropertyOffer();
        }

        let propertiesChanged = false;
        for (const [position, property] of this.properties) {
            if (property.owner === client.sessionId) {
                this.properties.delete(position);
                propertiesChanged = true;
            }
        }
        if (propertiesChanged) this.syncPropertyLevels();

        this.playerJoinOrder = this.playerJoinOrder.filter(
            sessionId => sessionId !== client.sessionId
        );

        void this.atualizarAvataresSalaPublica().catch(console.error);

        // Atualizar a espera de chegada caso alguém saia da sala.
        if (this.pendingMovementAnnouncement) {
            if (
                this.pendingMovementAnnouncement.sessionId ===
                client.sessionId
            ) {
                this.pendingMovementAnnouncement = undefined;
                this.state.movementAnnouncementPending = false;
            }
            else {
                this.pendingMovementAnnouncement.arrivedClients.delete(
                    client.sessionId
                );

                this.finishMovementAnnouncementIfReady(
                    client.sessionId
                );
            }
        }

        if (
            this.state.showFirstPlayerMessage &&
            wasSelectedFirstPlayer
        ) {
            const newFirstPlayer = this.chooseRandomFirstPlayer();

            if (newFirstPlayer !== "") {
                this.updateFirstPlayerAnnouncement(newFirstPlayer);
            } else {
                this.state.firstPlayerSessionId = "";
                this.state.firstPlayerName = "";
            }
        }

        if (
            this.state.showExtraRollMessage &&
            wasExtraRollPlayer
        ) {
            this.extraRollMessageDelay?.clear();
            this.extraRollMessageDelay = undefined;

            this.state.showExtraRollMessage = false;
            this.state.extraRollPlayerName = "";
            this.state.extraRollPlayerSessionId = "";
            this.state.extraRollReason = "";

            if (this.state.status === "playing" && wasTheirTurn) {
                this.nextTurn();
            }
        }

        if (
            this.state.showPrisonMessage &&
            wasPrisonMessagePlayer
        ) {
            this.prisonMessageDelay?.clear();
            this.prisonMessageDelay = undefined;

            this.state.showPrisonMessage = false;
            this.state.prisonPlayerName = "";
            this.state.prisonPlayerSessionId = "";
        }

        if (
            this.state.status === "waiting" &&
            wasHost
        ) {
            const nextHost = this.playerJoinOrder.find(
                sessionId => this.state.players.has(sessionId)
            );

            this.state.hostSessionId = nextHost ?? "";

            if (nextHost) {
                const nextHostPlayer = this.state.players.get(nextHost);

                console.log("==================================");
                console.log("ANFITRIÃO ANTERIOR SAIU:", client.sessionId);
                console.log("NOVA LIDERANÇA TRANSFERIDA!");
                console.log("NOVO ANFITRIÃO:", nextHost);
                console.log(
                    "JOGADOR:",
                    nextHostPlayer?.name ?? "Desconhecido"
                );
                console.log("==================================");
            } else {
                console.log(
                    "O anfitrião saiu e não existem jogadores restantes."
                );
            }
        }

        this.resetAutoStartCountdown();

        if (
            this.state.status === "playing" &&
            wasTheirTurn &&
            !(
                this.state.showExtraRollMessage &&
                wasExtraRollPlayer
            )
        ) {
            this.nextTurn();
        }
    }

    // --------------------------------------------------
    // ENCERRAMENTO DA SALA
    // --------------------------------------------------

    async onDispose() {
        this.closePropertyOffer();
        this.turnTimeout?.clear();
        this.autoStartInterval?.clear();
        this.startDelay?.clear();
        this.firstPlayerMessageDelay?.clear();
        this.extraRollMessageDelay?.clear();
        this.prisonMessageDelay?.clear();
        this.prisonAttemptDelay?.clear();

        this.pendingMovementAnnouncement = undefined;
        this.state.movementAnnouncementPending = false;

        await this.presence.srem(
            this.CODE_CHANNEL,
            this.roomId
        );

        console.log("Sala encerrada:", this.roomId);
    }

    // --------------------------------------------------
    // PRÓXIMO TURNO
    // --------------------------------------------------

    nextTurn(firstTurnSessionId?: string) {
        this.closePropertyOffer();
        this.turnTimeout?.clear();
        this.prisonAttemptDelay?.clear();
        this.prisonAttemptDelay = undefined;

        this.pendingMovementAnnouncement = undefined;
        this.state.movementAnnouncementPending = false;
        this.prisonMessageDelay?.clear();
        this.prisonMessageDelay = undefined;

        if (this.state.prisonMessageReason === "triple_doubles") {
            this.state.showPrisonMessage = false;
            this.state.prisonPlayerSessionId = "";
            this.state.prisonPlayerName = "";
            this.state.prisonMessageReason = "";
        }

        if (this.state.status !== "playing") {
            return;
        }

        const previousPlayer = this.state.players.get(
            this.state.currentTurn
        );

        if (previousPlayer) {
            previousPlayer.extraRollAvailable = false;
            previousPlayer.consecutiveDoubles = 0;
        }

        const sessionIds = [...this.state.players.keys()];

        if (sessionIds.length === 0) {
            this.state.currentTurn = "";
            this.state.turnDeadline = 0;
            return;
        }

        if (
            firstTurnSessionId &&
            sessionIds.includes(firstTurnSessionId)
        ) {
            this.state.currentTurn = firstTurnSessionId;
        } else {
            const previous = sessionIds.indexOf(this.state.currentTurn);

            this.state.currentTurn =
                sessionIds[(previous + 1) % sessionIds.length];
        }

        this.state.turnCount++;

        this.state.hasRolled = false;
        this.state.hasMoved = false;
        this.state.lastRollBy = "";
        this.state.dice1 = 0;
        this.state.dice2 = 0;

        const turnSessionId = this.state.currentTurn;
        const currentPlayer = this.state.players.get(turnSessionId);

        console.log("==================================");
        console.log("NOVO TURNO:", this.state.turnCount);
        console.log("JOGADOR:", currentPlayer?.name ?? "Desconhecido");
        console.log("SESSION ID:", turnSessionId);

        if (currentPlayer?.inPrison) {
            console.log(
                "JOGADOR ESTÁ PRESO: aguardando escolha para tentar escapar."
            );
        }

        console.log("==================================");

        this.startCurrentTurnTimer(turnSessionId);
    }

    // --------------------------------------------------
    // RECONEXÃO
    // --------------------------------------------------

    onDrop(client: Client, code: CloseCode) {
        this.allowReconnection(client, 30).catch(() => {});
    }

    onReconnect(client: Client) {
        console.log(client.sessionId, "reconectou!");
    }
}
