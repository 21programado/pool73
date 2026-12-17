import os
import random
import threading
from math import hypot

from flask import Flask, render_template, request
from flask_socketio import SocketIO, emit, join_room

app = Flask(__name__)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")

lock = threading.Lock()
rooms = {}      # código -> estado de la sala
sessions = {}   # sid -> (código, índice de jugador)

R = 10                       # radio de bola
L, RT, T, B = 30, 770, 30, 370   # límites del paño
MAXV = 7.0                   # velocidad máxima coherente con game.js


def group_of(i):
    if i in (0, 8):
        return None
    return "solid" if i < 8 else "stripe"


def new_balls():
    ids = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15]
    random.shuffle(ids)
    balls = [{"id": 0, "x": 220.0, "y": 200.0, "in": False}]
    k = 0
    for i in range(5):
        for j in range(i + 1):
            x = 560 + i * (R * 1.7320508 + 0.5)
            y = 200 + (j - i / 2) * (2 * R + 0.5)
            bid = 8 if k == 4 else ids.pop()   # la 8 al centro del triángulo
            balls.append({"id": bid, "x": x, "y": y, "in": False})
            k += 1
    return balls


def new_room():
    return {
        "players": [None, None],   # {"token", "sid"}
        "balls": new_balls(),
        "turn": 0,
        "groups": [None, None],    # "solid" / "stripe"
        "phase": "waiting",        # waiting | aiming | moving | over
        "inHand": False,
        "winner": None,
        "msg": "",
        "ver": 0,
    }


def public(room):
    return {
        "balls": room["balls"],
        "turn": room["turn"],
        "groups": room["groups"],
        "phase": room["phase"],
        "inHand": room["inHand"],
        "winner": room["winner"],
        "msg": room["msg"],
        "ver": room["ver"],
        "online": [bool(p and p["sid"]) for p in room["players"]],
    }


def broadcast(code):
    socketio.emit("state", public(rooms[code]), to=code)


@app.route("/")
def index():
    return render_template("index.html")


@socketio.on("join")
def on_join(data):
    code = (data.get("room") or "").strip().upper()[:8]
    token = data.get("token")
    if not code or not token:
        return
    with lock:
        room = rooms.setdefault(code, new_room())
        idx = next((i for i, p in enumerate(room["players"]) if p and p["token"] == token), None)
        if idx is None:
            idx = next((i for i, p in enumerate(room["players"]) if p is None), None)
            if idx is None:
                emit("full")
                return
            room["players"][idx] = {"token": token, "sid": None}
        room["players"][idx]["sid"] = request.sid
        sessions[request.sid] = (code, idx)
        join_room(code)
        if all(room["players"]) and room["phase"] == "waiting":
            room["phase"] = "aiming"
            room["msg"] = "¡Empieza la partida!"
            room["ver"] += 1
        elif room["phase"] == "moving" and room["turn"] == idx:
            # el que tiraba se reconectó: se vuelve a apuntar
            room["phase"] = "aiming"
            room["ver"] += 1
        emit("joined", {"idx": idx})
        broadcast(code)


@socketio.on("disconnect")
def on_disconnect():
    with lock:
        info = sessions.pop(request.sid, None)
        if not info:
            return
        code, idx = info
        room = rooms.get(code)
        if room and room["players"][idx] and room["players"][idx]["sid"] == request.sid:
            room["players"][idx]["sid"] = None
            broadcast(code)


@socketio.on("shot")
def on_shot(data):
    with lock:
        info = sessions.get(request.sid)
        if not info:
            return
        code, idx = info
        room = rooms[code]
        if room["phase"] != "aiming" or room["turn"] != idx:
            return
        try:
            vx, vy = float(data["vx"]), float(data["vy"])
            cx, cy = float(data["cue"]["x"]), float(data["cue"]["y"])
        except (KeyError, TypeError, ValueError):
            return
        sp = hypot(vx, vy)
        if sp > MAXV:
            vx, vy = vx / sp * MAXV, vy / sp * MAXV
        cue = room["balls"][0]
        if room["inHand"]:
            cue["x"] = min(max(cx, L + R), RT - R)
            cue["y"] = min(max(cy, T + R), B - R)
            cue["in"] = False
            room["inHand"] = False
        room["phase"] = "moving"
        room["msg"] = ""
        room["ver"] += 1
        socketio.emit(
            "shot",
            {"cue": {"x": cue["x"], "y": cue["y"]}, "vx": vx, "vy": vy},
            to=code,
            skip_sid=request.sid,
        )


@socketio.on("result")
def on_result(data):
    with lock:
        info = sessions.get(request.sid)
        if not info:
            return
        code, idx = info
        room = rooms[code]
        if room["phase"] != "moving" or room["turn"] != idx:
            return

        before_in = {b["id"]: b["in"] for b in room["balls"]}
        by_id = {b["id"]: b for b in room["balls"]}
        try:
            for nb in data["balls"]:
                bid = int(nb["id"])
                if bid not in by_id:
                    continue
                b = by_id[bid]
                if before_in[bid]:
                    continue  # una bola embocada no vuelve
                b["x"] = min(max(float(nb["x"]), L), RT)
                b["y"] = min(max(float(nb["y"]), T), B)
                b["in"] = bool(nb["in"])
        except (KeyError, TypeError, ValueError):
            return

        newly = [i for i, b in by_id.items() if b["in"] and not before_in[i]]
        scratch = 0 in newly
        objs = [i for i in newly if i != 0]
        g = room["groups"]

        # Asignación de grupo con la primera bola embocada (que no sea la 8)
        if g[idx] is None:
            first = next((i for i in objs if i != 8), None)
            if first is not None:
                g[idx] = group_of(first)
                g[1 - idx] = "stripe" if g[idx] == "solid" else "solid"

        room["ver"] += 1
        room["inHand"] = False

        if 8 in objs:
            mine = g[idx]
            cleared = mine is not None and all(
                before_in[i] for i in range(1, 16) if group_of(i) == mine
            )
            if cleared and not scratch:
                room["winner"] = idx
                room["msg"] = "Embocó la 8: ¡victoria!"
            else:
                room["winner"] = 1 - idx
                room["msg"] = (
                    "Embocó la 8 antes de tiempo: pierde."
                    if not cleared
                    else "Embocó la 8 con falta de blanca: pierde."
                )
            room["phase"] = "over"
            broadcast(code)
            return

        own = [i for i in objs if g[idx] is not None and group_of(i) == g[idx]]
        if scratch:
            cue = by_id[0]
            cue["in"], cue["x"], cue["y"] = False, 220.0, 200.0
            room["inHand"] = True
            room["turn"] = 1 - idx
            room["msg"] = "Falta: blanca embocada. El rival la coloca donde quiera."
        elif own:
            room["msg"] = "¡Embocó! Sigue tirando."
        else:
            room["turn"] = 1 - idx
            room["msg"] = "Cambio de turno."
        room["phase"] = "aiming"
        broadcast(code)


@socketio.on("rematch")
def on_rematch():
    with lock:
        info = sessions.get(request.sid)
        if not info:
            return
        code, _ = info
        room = rooms[code]
        if room["phase"] != "over":
            return
        loser = 1 - room["winner"]
        room.update(
            balls=new_balls(), groups=[None, None], phase="aiming",
            inHand=False, winner=None, turn=loser, msg="Revancha: rompe el perdedor.",
        )
        room["ver"] += 1
        broadcast(code)


if __name__ == "__main__":
    socketio.run(
        app,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", 5000)),
        allow_unsafe_werkzeug=True,
    )
