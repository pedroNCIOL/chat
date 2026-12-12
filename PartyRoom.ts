import { Room, Client, matchMaker } from "colyseus";
import { randomUUID } from "node:crypto";

// --------------------------------------------------
// CONFIGURACOES
// --------------------------------------------------

const MAX_PARTY_MEMBERS = 4;
const MAX_GAME_PLAYERS = 4;

const OFFLINE_INVITATION_DURATION = 120_000;

// --------------------------------------------------
// TIPOS
// --------------------------------------------------

type Member = {
    key: string;
    steamId: string;
    instanceId: string;
    name: string;
    color: string;
    character: number;
    sessionId: string;
    location: "menu" | "lobby" | "playing";
    gameRoomId: string;
    gameMode: GameMode | "";
};

type Party = {
    id: string;
    leader: string;
    members: string[];
    launching: boolean;
};

type Invitation = {
    id: string;
    partyId: string;
    senderKey: string;
    targetSteamId: string;
    targetInstanceId: string;
    expiresAt: number;
    delivered: boolean;
};

type GameMode = "public" | "private";

type RoomCandidate = {
    roomId: string;
    clients: number;
    maxClients: number;
    locked: boolean;
    private?: boolean;
};

type PartyReservation = {
    member: Member;
    json: string;
};

// --------------------------------------------------
// SALA DE GRUPOS
// --------------------------------------------------

export class PartyRoom extends Room {

    maxClients = 1000;
    autoDispose = false;

    private members = new Map<string, Member>();
    private parties = new Map<string, Party>();
    private rejoining = new Set<string>();
    private invitations = new Map<string, Invitation>();

    // --------------------------------------------------
    // IDENTIDADE DO JOGADOR
    // --------------------------------------------------

    private keyFor(
        steamId: string,
        instanceId: string
    ): string {

        return steamId + "|" + instanceId;
    }

    private memberOf(
        client: Client
    ): Member | undefined {

        return this.members.get(client.sessionId);
    }

    private memberByKey(
        key: string
    ): Member | undefined {

        return [...this.members.values()].find(
            member => member.key === key
        );
    }

    private partyOf(
        key: string
    ): Party | undefined {

        for (const party of this.parties.values()) {

            if (party.members.includes(key)) {
                return party;
            }
        }

        return undefined;
    }

    private clientOf(
        key: string
    ): Client | undefined {

        const member = this.memberByKey(key);

        if (!member) return undefined;

        return this.clients.find(
            client =>
                client.sessionId === member.sessionId
        );
    }

    // --------------------------------------------------
    // ICONE MONEY TOWN
    // --------------------------------------------------
    //
    // Cada identidade recebe um indice de 0 a 3.
    //
    // GameMaker:
    // 0 -> spr_icon_player1
    // 1 -> spr_icon_player2
    // 2 -> spr_icon_player3
    // 3 -> spr_icon_player4
    //
    // A foto Steam e escolhida no GameMaker
    // quando o integrante e amigo pela Steam.
    // --------------------------------------------------

    private iconFor(
        key: string
    ): number {

        let hash = 0;

        for (let i = 0; i < key.length; i++) {

            hash = (
                hash * 31 + key.charCodeAt(i)
            ) >>> 0;
        }

        return hash % 4;
    }

    // --------------------------------------------------
    // PUBLICAR ATUALIZACAO DO GRUPO
    // --------------------------------------------------

    private publish(
        party: Party
    ): void {

        const result = party.members
            .map(key => this.memberByKey(key))
            .filter(
                (member): member is Member =>
                    member !== undefined
            )
            .map(member => ({

                key: member.key,

                steamId: member.steamId,

                name: member.name,
                inLobby: member.location === "lobby" && member.gameRoomId !== "" && member.gameMode !== "",

                iconIndex: this.iconFor(
                    member.key
                )
            }));

        for (const key of party.members) {

            const client = this.clientOf(key);

            if (!client) continue;

            client.send(
                "party_group",
                {
                    partyId: party.id,

                    leaderKey: party.leader,

                    yourKey: key,

                    membersJson: JSON.stringify(
                        result
                    )
                }
            );
        }

        console.log(
            "[PARTY] Grupo atualizado:",
            party.id,
            "| Integrantes:",
            result.length,
            "| Lider:",
            party.leader
        );
    }

    // --------------------------------------------------
    // CRIAR GRUPO INDIVIDUAL
    // --------------------------------------------------

    private createSolo(
        member: Member
    ): Party {

        const party: Party = {

            id: randomUUID(),

            leader: member.key,

            members: [member.key],

            launching: false
        };

        this.parties.set(
            party.id,
            party
        );

        this.publish(party);

        return party;
    }

    // --------------------------------------------------
    // SAIR DO GRUPO ATUAL
    // --------------------------------------------------

    private detach(
        key: string
    ): void {

        const party = this.partyOf(key);

        if (!party) return;

        party.members = party.members.filter(
            memberKey => memberKey !== key
        );

        if (party.members.length === 0) {

            this.parties.delete(party.id);

            console.log(
                "[PARTY] Grupo vazio removido:",
                party.id
            );

            return;
        }

        if (party.leader === key) {

            party.leader = party.members[0];
        }

        party.launching = false;

        this.publish(party);
    }

    // --------------------------------------------------
    // ENVIAR ERRO PARA JOGADOR
    // --------------------------------------------------

    private sendError(
        client: Client,
        message: string
    ): void {

        client.send(
            "party_error",
            {
                message
            }
        );

        console.warn(
            "[PARTY] ERRO:",
            message
        );
    }

    // --------------------------------------------------
    // ENTREGAR CONVITE
    // --------------------------------------------------
    //
    // Esta funcao NAO cria uma partida.
    //
    // O convite e entregue ao GameMaker
    // pela mensagem "party_invitation".
    //
    // O GameMaker utiliza essa mensagem
    // para exibir o popup por 10 segundos.
    // --------------------------------------------------

    private deliver(
        invite: Invitation
    ): boolean {

        // ----------------------------------------------
        // LOCALIZAR DESTINATARIO
        // ----------------------------------------------

        const target = [...this.members.values()].find(
            member => {

                if (
                    member.steamId !==
                    invite.targetSteamId
                ) {
                    return false;
                }

                if (
                    invite.targetInstanceId !== "" &&
                    member.instanceId !==
                    invite.targetInstanceId
                ) {
                    return false;
                }

                return true;
            }
        );

        if (!target) {

            console.log(
                "[PARTY] Destinatario ainda nao conectado:",
                invite.targetSteamId,
                "| Instancia:",
                invite.targetInstanceId || "qualquer"
            );

            return false;
        }

        // ----------------------------------------------
        // LOCALIZAR REMETENTE
        // ----------------------------------------------

        const sender = this.memberByKey(
            invite.senderKey
        );

        const targetClient = this.clientOf(
            target.key
        );

        if (!sender || !targetClient) {

            console.warn(
                "[PARTY] Convite sem remetente " +
                "ou destinatario conectado:",
                invite.id
            );

            return false;
        }

        const party = this.parties.get(
            invite.partyId
        );

        if (!party) {

            console.warn(
                "[PARTY] Grupo do convite nao existe:",
                invite.partyId
            );

            return false;
        }

        if (
            party.launching ||
            party.members.length >= MAX_PARTY_MEMBERS
        ) {

            return false;
        }

        if (
            party.members.includes(target.key)
        ) {

            return false;
        }

        // ----------------------------------------------
        // INICIAR PRAZO DE 10 SEGUNDOS
        // ----------------------------------------------

        invite.delivered = true;

        // Convites entregues nao expiram por tempo.
        // Permanecem ate aceite/recusa ou cancelamento pelo servidor.
        invite.expiresAt = Number.POSITIVE_INFINITY;

        // ----------------------------------------------
        // ENVIAR POPUP AO DESTINATARIO
        // ----------------------------------------------

        targetClient.send(
            "party_invitation",
            {

                invitationId: invite.id,

                senderName: sender.name,

                // Permite identificar a foto Steam
                // do jogador que enviou o convite.
                senderSteamId: sender.steamId,

                senderInstanceId: sender.instanceId,

                partyId: invite.partyId,

                durationMs: 0
            }
        );

        console.log(
            "[PARTY] Convite entregue:",
            sender.name,
            "->",
            target.name,
            "| SteamID:",
            sender.steamId,
            "| Convite:",
            invite.id,
            "| Sem prazo de expiracao"
        );

        return true;
    }

    // --------------------------------------------------
    // EXCLUIR CONVITES EXPIRADOS
    // --------------------------------------------------

    private cleanupInvitations(): void {

        const now = Date.now();

        for (
            const [id, invite] of
            this.invitations.entries()
        ) {

            if (now < invite.expiresAt) {
                continue;
            }

            this.invitations.delete(id);

            console.log(
                "[PARTY] Convite expirado:",
                id
            );
        }
    }

    // ==================================================
    // BUSCA DE PARTIDAS
    // ==================================================

    // --------------------------------------------------
    // LOCALIZAR SALAS PUBLICAS COMPATIVEIS
    // --------------------------------------------------
    //
    // Grupo de 1:
    // pode entrar em sala com ate 3 jogadores.
    //
    // Grupo de 2:
    // pode entrar em sala com ate 2 jogadores.
    //
    // Grupo de 3:
    // pode entrar em sala com ate 1 jogador.
    //
    // Grupo de 4:
    // somente sala vazia.
    // --------------------------------------------------

    private async findCompatibleRooms(
        partySize: number
    ): Promise<RoomCandidate[]> {

        const rooms = await matchMaker.query({
            name: "my_room",
            mode: "public",
            locked: false,
            private: false
        });

        const compatible: RoomCandidate[] = [];

        for (const room of rooms) {

            const clients = Number(
                room.clients ?? 0
            );

            const maxClients = Number(
                room.maxClients ?? MAX_GAME_PLAYERS
            );

            const capacity = Math.min(
                maxClients,
                MAX_GAME_PLAYERS
            );

            const available =
                capacity - clients;

            // Ignorar salas bloqueadas.
            if (room.locked) continue;

            // Ignorar salas privadas.
            if (room.private) continue;

            // Todos devem caber na mesma sala.
            if (available < partySize) continue;

            if (capacity < partySize) continue;

            compatible.push({

                roomId: room.roomId,

                clients,

                maxClients,

                locked: room.locked,

                private: room.private
            });
        }

        // Priorizar salas mais cheias,
        // desde que tenham vagas suficientes.

        compatible.sort(
            (a, b) => b.clients - a.clients
        );

        console.log(
            "[PARTY] Busca publica:",
            partySize,
            "jogadores no grupo |",
            compatible.length,
            "salas compativeis"
        );

        return compatible;
    }

    // --------------------------------------------------
    // OPCOES DE ENTRADA NA PARTIDA
    // --------------------------------------------------

    private gameOptions(
        member: Member,
        mode: GameMode
    ) {

        return {

            mode,

            playerName: member.name.slice(0, 32),

            steamId: member.steamId,

            selectedColor: member.color,

            selectedCharacter: member.character
        };
    }

    // --------------------------------------------------
    // RESERVAR VAGAS PARA O GRUPO
    // --------------------------------------------------
    //
    // Todas as reservas precisam estar prontas
    // antes que o servidor envie "party_launch".
    // --------------------------------------------------

    private async reserveParty(
        roomId: string,
        participants: Member[],
        mode: GameMode
    ): Promise<PartyReservation[]> {

        const reservations: PartyReservation[] = [];

        for (const member of participants) {

            const reservation = await matchMaker.joinById(
                roomId,
                this.gameOptions(member, mode)
            );

            reservations.push({

                member,

                json: JSON.stringify(
                    reservation
                )
            });
        }

        return reservations;
    }

    // --------------------------------------------------
    // PROCURAR SALA OU CRIAR UMA NOVA
    // --------------------------------------------------

    private async findAndReserve(
        participants: Member[],
        mode: GameMode,
        requestedRoomId = ""
    ): Promise<{
        roomId: string;
        reservations: PartyReservation[];
    }> {

        const partySize = participants.length;

        if (
            partySize < 1 ||
            partySize > MAX_PARTY_MEMBERS
        ) {

            throw new Error(
                "Quantidade de jogadores invalida."
            );
        }

        // ----------------------------------------------
        // ENTRAR EM SALA ESPECIFICA COM O GRUPO
        // ----------------------------------------------

        if (requestedRoomId !== "") {
            // Salas privadas nao aparecem em query(): Colyseus as oculta
            // deliberadamente. O joinById consegue acessa-las por codigo.
            // onAuth da MyRoom verifica o modo solicitado, e cada reserva
            // valida a disponibilidade de vagas no matchmaker.
            // Nenhum cliente recebe party_launch se faltar UMA reserva.
            const reservations = await this.reserveParty(
                requestedRoomId,
                participants,
                mode
            );
            return {roomId: requestedRoomId, reservations};
        }

        // ----------------------------------------------
        // BUSCA PUBLICA
        // ----------------------------------------------

        if (mode === "public") {

            const candidates =
                await this.findCompatibleRooms(
                    partySize
                );

            for (const candidate of candidates) {

                // Consultar novamente, porque
                // a ocupacao pode ter mudado.

                const rooms = await matchMaker.query({
                    name: "my_room",
                    mode: "public",
                    roomId: candidate.roomId
                });

                const currentRoom = rooms[0];

                if (!currentRoom) continue;

                if (currentRoom.locked) continue;

                if (currentRoom.private) continue;

                const clients = Number(
                    currentRoom.clients ?? 0
                );

                const capacity = Math.min(
                    MAX_GAME_PLAYERS,
                    Number(
                        currentRoom.maxClients ??
                        MAX_GAME_PLAYERS
                    )
                );

                const available =
                    capacity - clients;

                if (available < partySize) {

                    console.log(
                        "[PARTY] Sala ignorada:",
                        candidate.roomId,
                        "| Vagas:",
                        available,
                        "| Grupo:",
                        partySize
                    );

                    continue;
                }

                try {

                    const reservations =
                        await this.reserveParty(
                            candidate.roomId,
                            participants,
                            mode
                        );

                    console.log(
                        "[PARTY] Sala publica encontrada:",
                        candidate.roomId,
                        "| Jogadores anteriores:",
                        clients,
                        "| Grupo:",
                        partySize,
                        "| Total esperado:",
                        clients + partySize
                    );

                    return {
                        roomId: candidate.roomId,
                        reservations
                    };

                } catch (error) {

                    // A sala pode ter sido ocupada
                    // por outros jogadores enquanto
                    // as reservas eram criadas.
                    //
                    // Nenhum party_launch e enviado
                    // para este conjunto incompleto.

                    console.warn(
                        "[PARTY] Falha ao reservar grupo em:",
                        candidate.roomId,
                        error
                    );
                }
            }
        }

        // ----------------------------------------------
        // NOVA PARTIDA
        // ----------------------------------------------
        //
        // Publica:
        // criar quando nenhuma sala existente
        // comportar o grupo inteiro.
        //
        // Privada:
        // criar sala nova para o grupo.
        // ----------------------------------------------

        const newRoom =
            await matchMaker.createRoom(
                "my_room",
                {
                    mode
                }
            );

        const reservations =
            await this.reserveParty(
                newRoom.roomId,
                participants,
                mode
            );

        console.log(
            "[PARTY] Nova partida criada:",
            newRoom.roomId,
            "| Modalidade:",
            mode,
            "| Integrantes do grupo:",
            partySize
        );

        return {

            roomId: newRoom.roomId,

            reservations
        };
    }

    // --------------------------------------------------
    // INICIAR PARTIDA COM GRUPO
    // --------------------------------------------------
    //
    // Esta e a unica funcao que inicia
    // matchmaking de partida.
    //
    // O convite "party_invite" NAO chama
    // esta funcao.
    // --------------------------------------------------

    private async launch(
        party: Party,
        mode: GameMode,
        requestedRoomId = ""
    ): Promise<void> {

        if (party.launching) return;

        party.launching = true;

        try {

            const memberKeys = [
                ...party.members
            ];

            const users = memberKeys.map(
                key => this.memberByKey(key)
            );

            if (
                users.some(
                    member => member === undefined
                )
            ) {

                throw new Error(
                    "Um integrante do grupo desconectou."
                );
            }

            const participants =
                users as Member[];

            // Nunca tirar um integrante de outra sala por meio do grupo.
            if (participants.some(member => member.location !== "menu")) {
                throw new Error(
                    "Todos os integrantes precisam estar no menu para entrar juntos."
                );
            }

            // ------------------------------------------
            // VALIDAR QUANTIDADE
            // ------------------------------------------

            if (
                participants.length < 1 ||
                participants.length > MAX_PARTY_MEMBERS
            ) {

                throw new Error(
                    "O grupo precisa ter de 1 a 4 jogadores."
                );
            }

            console.log(
                "[PARTY] Iniciando busca:",
                mode,
                "| Grupo:",
                party.id,
                "| Integrantes:",
                participants.length
            );

            // ------------------------------------------
            // LOCALIZAR SALA E RESERVAR
            // ------------------------------------------

            const result =
                await this.findAndReserve(
                    participants,
                    mode,
                    requestedRoomId
                );

            // ------------------------------------------
            // VERIFICAR SE O GRUPO MUDOU
            // ------------------------------------------

            if (
                party.members.length !== memberKeys.length ||
                party.members.some(
                    (key, index) =>
                        key !== memberKeys[index]
                )
            ) {

                throw new Error(
                    "O grupo mudou durante a busca."
                );
            }

            // ------------------------------------------
            // CONFERIR CONEXOES
            // ------------------------------------------

            for (const member of participants) {

                if (!this.clientOf(member.key)) {

                    throw new Error(
                        "Um integrante desconectou " +
                        "durante a busca."
                    );
                }
            }

            // ------------------------------------------
            // ENVIAR ENTRADA A TODOS
            // ------------------------------------------

            for (const item of result.reservations) {

                const client = this.clientOf(
                    item.member.key
                );

                if (!client) continue;

                client.send(
                    "party_launch",
                    {

                        reservationJson: item.json,

                        roomId: result.roomId,

                        mode
                    }
                );
            }

            console.log(
                "[PARTY] Grupo enviado para partida:",
                party.id,
                "| Jogadores:",
                participants.length,
                "| Sala:",
                result.roomId
            );

        } catch (error) {

            console.error(
                "[PARTY] Erro ao iniciar partida:",
                error
            );

            const message =
                error instanceof Error
                    ? error.message
                    : "Erro ao iniciar partida.";

            for (const key of party.members) {

                const client =
                    this.clientOf(key);

                client?.send(
                    "party_error",
                    {
                        message
                    }
                );
            }

        } finally {

            // Liberar nova tentativa caso
            // todos voltem ao menu.
            party.launching = false;
        }
    }

    // ==================================================
    // EVENTOS DA PARTYROOM
    // ==================================================

    onCreate() {

        console.log(
            "[PARTY] Sistema de grupos iniciado."
        );

        // --------------------------------------------------
        // LIMPAR CONVITES EXPIRADOS
        // --------------------------------------------------

        this.clock.setInterval(
            () => {
                this.cleanupInvitations();
            },
            1000
        );

        // --------------------------------------------------
        // ATUALIZAR PERFIL DO JOGADOR
        // --------------------------------------------------

        this.onMessage(
            "party_profile",
            (client, data) => {

                const member =
                    this.memberOf(client);

                if (!member) return;

                const color = String(
                    data?.color ?? "red"
                );

                member.color = [
                    "red",
                    "blue",
                    "green",
                    "yellow"
                ].includes(color)
                    ? color
                    : "red";

                const character = Number(
                    data?.character ?? 0
                );

                member.character =
                    Number.isInteger(character)
                        ? Math.max(
                            0,
                            Math.min(3, character)
                        )
                        : 0;
            }
        );

        // --------------------------------------------------
        // CONVIDAR JOGADOR PARA O GRUPO
        // --------------------------------------------------
        //
        // Nao cria sala publica.
        // Nao cria sala privada.
        // Apenas envia um convite.
        // --------------------------------------------------

        this.onMessage(
            "party_invite",
            (client, data) => {

                const sender =
                    this.memberOf(client);

                if (!sender) return;

                const party =
                    this.partyOf(sender.key);

                if (!party) return;

                // ------------------------------------------
                // VALIDAR GRUPO
                // ------------------------------------------

                if (party.launching) {

                    this.sendError(
                        client,
                        "O grupo esta iniciando uma partida."
                    );

                    return;
                }

                if (party.leader !== sender.key) {

                    this.sendError(
                        client,
                        "Somente o lider pode convidar."
                    );

                    return;
                }

                if (
                    party.members.length >=
                    MAX_PARTY_MEMBERS
                ) {

                    this.sendError(
                        client,
                        "O grupo ja esta cheio."
                    );

                    return;
                }


        // --------------------------------------------------
        // IDENTIFICAR DESTINATARIO - CORRIGIDO
        // --------------------------------------------------

        const rawId = String(
            data?.targetId ?? ""
        ).trim();

        let targetSteamId = rawId;
        let targetInstanceId = "";

        // --------------------------------------------------
        // CONTA MONEY TOWN DE DESENVOLVIMENTO
        // --------------------------------------------------

        if (rawId.startsWith("dev:")) {

            const parts = rawId.split(":");

            if (
                parts.length !== 3 ||
                !/^\d{17}$/.test(parts[1]) ||
                !/^[A-Za-z0-9]{6}$/.test(parts[2])
            ) {

                this.sendError(
                    client,
                    "Identidade de desenvolvimento invalida."
                );

                return;
            }

            targetSteamId = parts[1];
            targetInstanceId = parts[2];
        }

        // --------------------------------------------------
        // VALIDAR STEAM ID
        // --------------------------------------------------

        if (!/^\d{17}$/.test(targetSteamId)) {

            this.sendError(
                client,
                "Identidade do amigo invalida."
            );

            return;
        }

        // --------------------------------------------------
        // RESOLVER CONTA NORMAL SEM INSTANCE ID
        // --------------------------------------------------
        //
        // Uma conta normal pode usar a mesma SteamID
        // que outra janela em desenvolvimento.
        //
        // Portanto, somente a SteamID nao e suficiente
        // para identificar o destinatario.
        //
        // Se o destino estiver conectado, procurar
        // exatamente uma outra instancia compativel.
        //
        // Nunca escolher uma janela aleatoria.
        // --------------------------------------------------

        if (targetInstanceId === "") {

            const candidates = [
                ...this.members.values()
            ].filter(member => {

                return (
                    member.steamId === targetSteamId &&
                    member.key !== sender.key
                );
            });

            if (candidates.length === 1) {

                targetInstanceId =
                    candidates[0].instanceId;

            } else if (
                targetSteamId === sender.steamId ||
                candidates.length > 1
            ) {

                this.sendError(
                    client,
                    candidates.length > 1
                        ? "Existem varias janelas com essa SteamID. Destinatario ambiguo."
                        : "Nao foi encontrada outra janela para convidar."
                );

                return;
            }

            // Se for outra SteamID e nao houver nenhuma
            // conexao, manter o convite externo/offline.
        }

        // --------------------------------------------------
        // IMPEDIR CONVITE PARA A PROPRIA INSTANCIA
        // --------------------------------------------------

        const targetKey = targetInstanceId !== ""
            ? this.keyFor(
                targetSteamId,
                targetInstanceId
            )
            : "";

        if (
            targetKey === sender.key ||
            (
                targetSteamId === sender.steamId &&
                targetInstanceId === sender.instanceId
            )
        ) {

            this.sendError(
                client,
                "Voce nao pode convidar sua propria janela."
            );

            return;
        }

        // --------------------------------------------------
        // LOG DE IDENTIDADE
        // --------------------------------------------------

        console.log(
            "[PARTY] DESTINATARIO RESOLVIDO",
            "| Remetente:", sender.key,
            "| SteamID:", targetSteamId,
            "| Instancia:", targetInstanceId || "offline",
            "| Destino:", targetKey || "sem sessao"
        );


                // ------------------------------------------
                // VERIFICAR SE JA ESTA NO GRUPO
                // ------------------------------------------

                if (
                    targetKey !== "" &&
                    party.members.includes(targetKey)
                ) {

                    this.sendError(
                        client,
                        "Esse jogador ja esta no grupo."
                    );

                    return;
                }

                // ------------------------------------------
                // EVITAR CONVITES DUPLICADOS
                // ------------------------------------------

                for (
                    const invite of
                    this.invitations.values()
                ) {

                    if (
                        invite.partyId === party.id &&
                        invite.targetSteamId === targetSteamId &&
                        invite.targetInstanceId ===
                        targetInstanceId &&
                        Date.now() < invite.expiresAt
                    ) {

                        this.sendError(
                            client,
                            "Ja existe um convite pendente " +
                            "para esse jogador."
                        );

                        return;
                    }
                }

                // ------------------------------------------
                // REGISTRAR CONVITE
                // ------------------------------------------

                const invite: Invitation = {

                    id: randomUUID(),

                    partyId: party.id,

                    senderKey: sender.key,

                    targetSteamId,

                    targetInstanceId,

                    expiresAt:
                        Date.now() +
                        OFFLINE_INVITATION_DURATION,

                    delivered: false
                };

                this.invitations.set(
                    invite.id,
                    invite
                );

                // ------------------------------------------
                // TENTAR ENTREGAR AGORA
                // ------------------------------------------

                const delivered =
                    this.deliver(invite);

                // ------------------------------------------
                // RESPONDER AO REMETENTE
                // ------------------------------------------

                client.send(
                    "party_invite_result",
                    {

                        ok: true,

                        delivered,

                        invitationId: invite.id,

                        partyId: party.id
                    }
                );

                console.log(
                    "[PARTY] Convite criado:",
                    invite.id,
                    "| De:",
                    sender.name,
                    "| Para SteamID:",
                    targetSteamId,
                    "| Instancia:",
                    targetInstanceId || "qualquer",
                    "| Entregue:",
                    delivered
                );
            }
        );

        // --------------------------------------------------
        // ACEITAR OU RECUSAR CONVITE
        // --------------------------------------------------

        this.onMessage(
            "party_reply",
            (client, data) => {

                const member =
                    this.memberOf(client);

                if (!member) return;

                const invitationId = String(
                    data?.invitationId ?? ""
                );

                const accept =
                    data?.accept === true;

                const invite =
                    this.invitations.get(
                        invitationId
                    );

                // ------------------------------------------
                // VERIFICAR CONVITE
                // ------------------------------------------

                if (!invite) {

                    this.sendError(
                        client,
                        "Convite expirado ou inexistente."
                    );

                    return;
                }

                // ------------------------------------------
                // VALIDAR DESTINATARIO
                // ------------------------------------------

                if (
                    invite.targetSteamId !==
                    member.steamId
                ) {

                    this.sendError(
                        client,
                        "Este convite nao pertence a voce."
                    );

                    return;
                }

                if (
                    invite.targetInstanceId !== "" &&
                    invite.targetInstanceId !==
                    member.instanceId
                ) {

                    this.sendError(
                        client,
                        "Este convite pertence a outra instancia."
                    );

                    return;
                }

                // ------------------------------------------
                // VALIDAR PRAZO DE 10 SEGUNDOS
                // ------------------------------------------

                if (
                    !invite.delivered ||
                    Date.now() >= invite.expiresAt
                ) {

                    this.invitations.delete(
                        invitationId
                    );

                    this.sendError(
                        client,
                        "O convite expirou."
                    );

                    return;
                }

                // ------------------------------------------
                // RECUSAR
                // ------------------------------------------

                if (!accept) {

                    this.invitations.delete(
                        invitationId
                    );

                    client.send(
                        "party_reply_result",
                        {
                            ok: true,
                            accepted: false,
                            invitationId
                        }
                    );

                    console.log(
                        "[PARTY] Convite recusado:",
                        member.name,
                        "| ID:",
                        invitationId
                    );

                    return;
                }

                // ------------------------------------------
                // ACEITAR
                // ------------------------------------------

                const party =
                    this.parties.get(
                        invite.partyId
                    );

                if (!party) {

                    this.invitations.delete(
                        invitationId
                    );

                    this.sendError(
                        client,
                        "O grupo nao existe mais."
                    );

                    return;
                }

                if (party.launching) {

                    this.sendError(
                        client,
                        "O grupo ja esta entrando numa partida."
                    );

                    return;
                }

                if (
                    party.members.length >=
                    MAX_PARTY_MEMBERS
                ) {

                    this.invitations.delete(
                        invitationId
                    );

                    this.sendError(
                        client,
                        "O grupo esta cheio."
                    );

                    return;
                }

                const sender =
                    this.memberByKey(
                        invite.senderKey
                    );

                if (
                    !sender ||
                    !party.members.includes(
                        sender.key
                    )
                ) {

                    this.invitations.delete(
                        invitationId
                    );

                    this.sendError(
                        client,
                        "Quem enviou o convite " +
                        "nao esta mais no grupo."
                    );

                    return;
                }

                // ------------------------------------------
                // ENTRAR NO GRUPO
                // ------------------------------------------

                this.invitations.delete(
                    invitationId
                );

                // Remover do grupo anterior.
                this.detach(member.key);

                // Registrar no novo grupo.
                if (!party.members.includes(member.key)) {

                    party.members.push(
                        member.key
                    );
                }

                // Atualizar todos os integrantes.
                this.publish(party);

                client.send(
                    "party_reply_result",
                    {
                        ok: true,
                        accepted: true,
                        invitationId,
                        partyId: party.id
                    }
                );

                console.log(
                    "[PARTY] CONVITE ACEITO:",
                    member.name,
                    "| Grupo:",
                    party.id,
                    "| Integrantes:",
                    party.members.length
                );
            }
        );

        // --------------------------------------------------
        // SAIR DO GRUPO
        // --------------------------------------------------

        this.onMessage(
            "party_leave",
            client => {

                const member =
                    this.memberOf(client);

                if (!member) return;

                this.detach(member.key);

                this.createSolo(member);

                console.log(
                    "[PARTY] Jogador saiu do grupo:",
                    member.name
                );
            }
        );

        // --------------------------------------------------
        // ACOMPANHAR O JOGADOR SEM DESFAZER O GRUPO AO SAIR DO LOBBY
        // --------------------------------------------------

        this.onMessage("party_presence", (client, data) => {
            const member = this.memberOf(client);
            if (!member) return;

            const location = String(data?.location ?? "menu");
            const roomId = String(data?.roomId ?? "").trim();

            if (
                location !== "menu" &&
                location !== "lobby" &&
                location !== "playing"
            ) {
                return;
            }

            // O lobby e o grupo sao independentes.
            // Voltar ao menu nao desfaz o grupo.
            member.location = location as Member["location"];
            member.gameRoomId = location === "menu" ? "" : roomId;
            member.gameMode = location !== "menu" && (data?.mode === "public" || data?.mode === "private")
                ? data.mode
                : "";

            const presenceParty = this.partyOf(member.key);
            if (presenceParty && presenceParty.leader === member.key && presenceParty.members.length >= 2) {
                this.publish(presenceParty);
            }

            console.log(
                "[PARTY] Presenca:", member.name,
                "| Estado:", location,
                "| Sala:", roomId || "nenhuma"
            );

            // Separar somente o jogador que iniciou a partida
            // sem o restante do grupo, nunca quem ficou no menu.
            const separarSeJogouSozinho = (key: string, expectedRoomId: string): void => {
                const current = this.memberByKey(key);
                if (
                    !current ||
                    current.location !== "playing" ||
                    current.gameRoomId !== expectedRoomId
                ) {
                    return;
                }

                const currentParty = this.partyOf(key);
                if (!currentParty || currentParty.members.length <= 1) return;

                // Integrante que permaneceu no menu nao acompanhou a partida.
                // Integrante em outra sala tambem nao acompanhou.
                const algumFicouFora = currentParty.members.some(otherKey => {
                    if (otherKey === key) return false;
                    const other = this.memberByKey(otherKey);
                    return (
                        other === undefined ||
                        other.location === "menu" ||
                        other.gameRoomId !== expectedRoomId
                    );
                });

                if (!algumFicouFora) return;

                this.detach(key);
                this.createSolo(current);

                console.log(
                    "[PARTY] Integrante separado ao iniciar partida sem o grupo:",
                    current.name,
                    "| Sala:", expectedRoomId
                );
            };

            if (location === "playing" && roomId !== "") {
                const key = member.key;
                const currentParty = this.partyOf(key);
                if (!currentParty || currentParty.members.length <= 1) return;

                const outroJaVoltouAoMenu = currentParty.members.some(otherKey => {
                    if (otherKey === key) return false;
                    const other = this.memberByKey(otherKey);
                    return other !== undefined && other.location === "menu";
                });

                if (outroJaVoltouAoMenu) {
                    // O grupo nao foi junto: separar imediatamente.
                    separarSeJogouSozinho(key, roomId);
                } else {
                    // Quando todos entram juntos pode haver atraso no loading.
                    // Aguardar antes de conferir presencas inconsistentes.
                    this.clock.setTimeout(() => {
                        separarSeJogouSozinho(key, roomId);
                    }, 8000);
                }
            }

            if (location === "menu") {
                // Caso o evento de entrada na partida tenha chegado primeiro,
                // verificar agora quem ja esta jogando sem este integrante.
                const party = this.partyOf(member.key);
                if (!party) return;

                const playingMembers = party.members
                    .map(key => this.memberByKey(key))
                    .filter((other): other is Member =>
                        other !== undefined &&
                        other.key !== member.key &&
                        other.location === "playing" &&
                        other.gameRoomId !== ""
                    );

                for (const playing of playingMembers) {
                    separarSeJogouSozinho(playing.key, playing.gameRoomId);
                }
            }
        });

        // --------------------------------------------------
        // INICIAR PARTIDA
        // --------------------------------------------------
        //
        // Somente o lider pode executar.
        //
        // Este evento e separado de party_invite.
        // --------------------------------------------------

        this.onMessage("party_rejoin", async (client) => {
            const member = this.memberOf(client);
            const party = member && this.partyOf(member.key);
            if (!member || !party || party.leader === member.key || party.members.length < 2) {
                this.sendError(client, "Voce nao esta em um grupo com lider.");
                return;
            }

            const leader = this.memberByKey(party.leader);
            if (party.launching || member.location !== "menu" || !leader ||
                leader.location !== "lobby" || !leader.gameRoomId || !leader.gameMode) {
                this.sendError(client, "O lobby do lider nao esta disponivel.");
                return;
            }

            if (this.rejoining.has(member.key)) return;
            this.rejoining.add(member.key);
            const roomId = leader.gameRoomId;
            const mode = leader.gameMode;

            try {
                const [reservation] = await this.reserveParty(roomId, [member], mode);
                if (this.memberOf(client) !== member) return;
                if (this.partyOf(member.key) !== party || party.leader !== leader.key ||
                    leader.location !== "lobby" || leader.gameRoomId !== roomId ||
                    leader.gameMode !== mode || member.location !== "menu") {
                    this.sendError(client, "O lider saiu desse lobby ou o grupo mudou.");
                    return;
                }

                client.send("party_launch", {
                    reservationJson: reservation.json,
                    roomId,
                    mode
                });
            } catch {
                this.sendError(client, "O lobby do grupo esta cheio, fechado ou ja iniciou.");
            } finally {
                this.rejoining.delete(member.key);
            }
        });

        this.onMessage(
            "party_start",
            (client, data) => {

                const member =
                    this.memberOf(client);

                if (!member) return;

                const party =
                    this.partyOf(member.key);

                if (!party) return;

                if (
                    party.leader !==
                    member.key
                ) {

                    this.sendError(
                        client,
                        "Somente o lider pode iniciar a partida."
                    );

                    return;
                }

                if (party.launching) return;

                const mode: GameMode =
                    data?.mode === "private"
                        ? "private"
                        : "public";

                console.log(
                    "[PARTY] Lider iniciou partida:",
                    member.name,
                    "| Modalidade:",
                    mode,
                    "| Integrantes:",
                    party.members.length
                );

                const requestedRoomId = String(
                    data?.roomId ?? ""
                ).trim();

                if (requestedRoomId !== "" && !/^[A-Za-z0-9]{6}$/.test(requestedRoomId)) {
                    this.sendError(client, "Codigo de sala invalido.");
                    return;
                }

                void this.launch(
                    party,
                    mode,
                    requestedRoomId
                );
            }
        );
    }

    // --------------------------------------------------
    // JOGADOR ENTROU NA PARTYROOM
    // --------------------------------------------------

    onJoin(
        client: Client,
        options: any
    ) {

        const steamId = String(
            options?.steamId ?? ""
        ).trim();

        const instanceId = String(
            options?.instanceId ??
            client.sessionId
        ).trim();

        // ----------------------------------------------
        // VALIDAR IDENTIDADE
        // ----------------------------------------------

        if (
            !/^\d{17}$/.test(steamId)
        ) {

            this.sendError(
                client,
                "SteamID invalido."
            );

            return;
        }

        const name = String(
            options?.playerName ??
            "Jogador"
        ).slice(0, 32);

        const key = this.keyFor(
            steamId,
            instanceId
        );

        // ----------------------------------------------
        // EVITAR DUPLICACAO
        // ----------------------------------------------

        for (
            const existing of
            this.members.values()
        ) {

            if (existing.key === key) {

                this.detach(
                    existing.key
                );

                this.members.delete(
                    existing.sessionId
                );
            }
        }

        // ----------------------------------------------
        // CRIAR REGISTRO
        // ----------------------------------------------

        const member: Member = {

            key,

            steamId,

            instanceId,

            name,

            color: "red",

            character: 0,

            sessionId: client.sessionId,
            location: "menu",
            gameRoomId: "",
            gameMode: ""
        };

        this.members.set(
            client.sessionId,
            member
        );

        // Iniciar com grupo individual.
        this.createSolo(member);

        console.log(
            "[PARTY] Jogador conectado:",
            name,
            "| SteamID:",
            steamId,
            "| Instancia:",
            instanceId
        );

        // ----------------------------------------------
        // ENTREGAR CONVITES OFFLINE
        // ----------------------------------------------
        //
        // Caso um amigo abra o jogo depois
        // de receber uma notificacao Steam,
        // verificar convites ainda pendentes.
        // ----------------------------------------------

        for (
            const invite of
            this.invitations.values()
        ) {

            if (invite.delivered) {
                continue;
            }

            if (
                Date.now() >=
                invite.expiresAt
            ) {
                continue;
            }

            if (
                invite.targetSteamId !==
                steamId
            ) {
                continue;
            }

            if (
                invite.targetInstanceId !== "" &&
                invite.targetInstanceId !==
                instanceId
            ) {
                continue;
            }

            this.deliver(invite);
        }
    }

    // --------------------------------------------------
    // JOGADOR DESCONECTOU
    // --------------------------------------------------

    onLeave(
        client: Client
    ) {

        const member =
            this.memberOf(client);

        if (!member) return;

        this.detach(member.key);

        this.members.delete(
            client.sessionId
        );

        console.log(
            "[PARTY] Jogador desconectado:",
            member.name,
            "| ID:",
            member.key
        );
    }
}
