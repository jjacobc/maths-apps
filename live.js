// Shared live-class code for the maths apps (join codes, waiting room, shared clock).
// Any app can use it: load with <script type="module" src="../live.js"></script>
// and then wait for  window.__liveResolve  to hand over the API (see Isolate x).
//
// Data layout in the Firebase Realtime Database:
//   sessions/<code>/teacher     the teacher's anonymous ID (only they can change the session)
//   sessions/<code>/status      "waiting" | "running" | "ended"
//   sessions/<code>/settings    whatever the app wants students to receive
//   sessions/<code>/startAt     server time (ms) when the quiz starts
//   sessions/<code>/players/<uid>   { name }
//   sessions/<code>/results/<uid>   whatever the app reports

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, get, set, update, remove, onValue } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const GO_DELAY = 3000;   // the quiz starts this long after the teacher presses Go (3, 2, 1 countdown)

async function start() {
    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getDatabase(app);

    // Sign in invisibly. The same browser keeps the same ID, so a refresh can rejoin.
    await signInAnonymously(auth);
    const uid = auth.currentUser.uid;

    // How far this device's clock is from the server's, so everyone shares one clock
    let offset = 0;
    await new Promise((resolve) => {
        onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
            offset = snap.val() || 0;
            resolve();
        });
    });

    const at = (code, path) => ref(db, "sessions/" + code + (path ? "/" + path : ""));

    return {
        uid: uid,

        // Server time, and a server time converted to this device's clock
        serverNow: () => Date.now() + offset,
        toLocal: (serverMs) => serverMs - offset,

        // Teacher: make a session with a free 6-digit code
        async createSession(settings) {
            for (let tries = 0; tries < 20; tries++) {
                const code = String(100000 + Math.floor(Math.random() * 900000));
                if (!(await get(at(code))).exists()) {
                    await set(at(code), { teacher: uid, status: "waiting", settings: settings, created: Date.now() + offset });
                    return code;
                }
            }
            throw new Error("no free code");
        },

        // Teacher: start the quiz for everyone, a few seconds from now
        go: (code) => update(at(code), { status: "running", startAt: Date.now() + offset + GO_DELAY }),
        end: (code) => update(at(code), { status: "ended" }),
        close: (code) => remove(at(code)),

        // Everyone: call back with the whole session whenever it changes (null if it's gone).
        // Returns a function that stops listening.
        watch(code, callback) {
            return onValue(at(code), (snap) => callback(snap.val()));
        },

        // Student: join a session. Returns { session } or { error: "notfound" | "started" | "ended" }
        async join(code, name) {
            const session = (await get(at(code))).val();
            if (!session) return { error: "notfound" };
            const already = !!(session.players && session.players[uid]);
            if (session.status === "ended" && !already) return { error: "ended" };
            if (session.status !== "waiting" && !already) return { error: "started" };
            if (session.status === "waiting") await set(at(code, "players/" + uid), { name: name });
            return { session: session };
        },

        // Student: leave before the quiz starts
        leave: (code) => remove(at(code, "players/" + uid)),

        // Student: send the latest score
        report: (code, data) => set(at(code, "results/" + uid), data)
    };
}

start().then(
    (api) => { window.Live = api; window.__liveResolve && window.__liveResolve(api); },
    (error) => { window.__liveReject && window.__liveReject(error); }
);
