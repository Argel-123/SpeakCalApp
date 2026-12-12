(function () {
    "use strict";

    /* ---------- Settings ---------- */

    const OPERATORS = "+-*/%";
    const DEFAULT_STATUS = "Tap the microphone to speak";
    const VOICE_LANGUAGE = "en-US";   // you can try "en-PH" if it recognizes you better
    const MAX_GUESSES = 5;            // alternative guesses checked for each phrase
    const SILENCE_MS = 2000;          // stop listening after this much silence
    const MAX_LISTEN_MS = 30000;      // never listen for longer than this
    const DIVIDE_BY_ZERO = "Cannot divide by zero";

    // Phone (Cordova app) listening
    const PHONE_LANGUAGES = ["en-PH", "en-US"];   // the first one the phone's recognizer supports is used
    const MAX_ROUNDS = 4;                          // most phrases joined into one calculation
    const ROUND_GAP_MS = 500;                      // short pause between phrases
    const START_DELAY_MS = 400;                    // pause after the spoken answer, before the mic opens
    const PLUGIN_MISSING_MESSAGE = "Voice plugin not found. Run: cordova plugin add cordova-plugin-speechrecognition, then rebuild and run the app on your phone.";
    const NOT_AVAILABLE_MESSAGE = "Speech recognition isn't available on this phone. Install or update the Google app.";
    const PERMISSION_MESSAGE = "Microphone permission is off. Allow it in your phone's settings, then tap the mic again.";

    // Spoken number words and their values
    const NUMBER_WORDS = {
        zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
        seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
        thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
        seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
        thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60,
        seventy: 70, eighty: 80, ninety: 90,
        hundred: 100, thousand: 1000, million: 1000000,
        billion: 1000000000, trillion: 1000000000000
    };

    // Scale words, also used when a number is written with digits ("2 billion")
    const SCALE_VALUES = {
        hundred: 100, thousand: 1000, million: 1000000,
        billion: 1000000000, trillion: 1000000000000
    };

    // Words that speech recognition often mixes up with numbers ("to" for "two").
    // They only count as numbers when they sit where a number belongs, like "to plus to".
    const SOUNDALIKE_NUMBERS = {
        to: 2, too: 2, for: 4, fore: 4, ate: 8, won: 1, tree: 3, free: 3
    };

    // Spoken phrases turned into calculator symbols (longer phrases come first)
    const SPOKEN_SYMBOLS = [
        [/\bequal(s)? to\b/g, " "],
        [/\b(please|tell me|can you|could you|hey|okay|ok|so|calculate|compute|what is|what are|what s|the answer is|answer is|the result is|result is|equals|equal)\b/g, " "],
        [/\b(added to|add to)\b/g, " + "],
        [/\b(add|added|adding|plus|plush)\b/g, " + "],
        [/\b(divided|divide|divides) (by|buy|bye)\b/g, " / "],
        [/\b(divided|divide|divides|over|slash)\b/g, " / "],
        [/\b(multiplied|multiply|multiplies|times) (by|buy|bye)\b/g, " * "],
        [/\b(multiplied with|multiplied|multiply|times|into|star|asterisk)\b/g, " * "],
        [/\bx\b/g, " * "],
        [/\b(subtracted|subtract|subtracting|minus|take away)\b/g, " - "],
        [/\bnegative\b/g, " - "],
        [/\bper ?cent(age)? of\b/g, " % * "],
        [/\b(percent(age)?|per ?cent)\b/g, " % "],
        [/\b(decimal point|point|dot|decimal)\b/g, " . "],
        [/\b(open|left) (bracket|brackets|parenthesis|parentheses|paren|brace)\b/g, " ( "],
        [/\b(close|right|end) (bracket|brackets|parenthesis|parentheses|paren|brace)\b/g, " ) "]
    ];

    const SPEECH_ERRORS = {
        "no-speech": "No speech detected.",
        "audio-capture": "No microphone was found.",
        "not-allowed": "Microphone permission denied.",
        "network": "Speech service unavailable. Check your connection."
    };

    /* ---------- State ---------- */

    let expression = "";              // the calculation being typed, e.g. "25+10"
    let resultText = "0";             // the last answer shown on the big line
    let lastFormula = "";             // the formula behind the last answer
    let justCalculated = false;       // true right after "="
    let errorShown = false;
    let listening = false;
    let stopActiveSession = null;     // ends the current browser listening session early

    let formulaEl, resultEl, micBtn, statusEl, historyList;

    /* ---------- Helpers ---------- */

    function has(object, key) {
        return Object.prototype.hasOwnProperty.call(object, key);
    }

    function setStatus(text) {
        statusEl.textContent = text;
    }

    function setListening(on) {
        listening = on;
        micBtn.classList.toggle("listening", on);
    }

    function finishListening(message) {
        setListening(false);
        stopActiveSession = null;
        if (message) setStatus(message);
    }

    function prettify(text) {
        return text.replace(/\*/g, "×").replace(/\//g, "÷").replace(/-/g, "−");
    }

    function formatNumber(value) {
        if (!Number.isFinite(value)) throw new Error("Result is too large");

        const fixed = value.toFixed(10);
        if (fixed.indexOf("e") !== -1) return String(value);

        const text = fixed.replace(/\.?0+$/, "");
        return text === "-0" ? "0" : text;
    }

    function spokenNumber(text) {
        return text.replace(/-/g, "minus ").replace(/\./g, " point ");
    }

    /* ---------- Safe calculator (no eval) ---------- */

    function tokenize(input) {
        const tokens = [];
        let i = 0;

        while (i < input.length) {
            const ch = input[i];

            if (ch === " ") {
                i++;
                continue;
            }

            if (/[0-9.]/.test(ch)) {
                let number = "";
                while (i < input.length && /[0-9.]/.test(input[i])) {
                    number += input[i];
                    i++;
                }
                if (!/^(\d+\.?\d*|\.\d+)$/.test(number)) {
                    throw new Error("Invalid number");
                }
                tokens.push({ type: "num", value: parseFloat(number) });
            } else if (OPERATORS.indexOf(ch) !== -1 || ch === "(" || ch === ")") {
                tokens.push({ type: ch });
                i++;
            } else {
                throw new Error("Invalid character");
            }
        }

        return tokens;
    }

    function evaluate(input) {
        const tokens = tokenize(input);
        let pos = 0;

        function peekType() {
            return pos < tokens.length ? tokens[pos].type : null;
        }

        function take() {
            return tokens[pos++];
        }

        // expression := term (("+" | "-") term)*
        function parseExpression() {
            let value = parseTerm();
            while (peekType() === "+" || peekType() === "-") {
                const op = take().type;
                const right = parseTerm();
                value = op === "+" ? value + right : value - right;
            }
            return value;
        }

        // term := unary (("*" | "/") unary)*
        function parseTerm() {
            let value = parseUnary();
            while (peekType() === "*" || peekType() === "/") {
                const op = take().type;
                const right = parseUnary();
                if (op === "/" && right === 0) {
                    throw new Error(DIVIDE_BY_ZERO);
                }
                value = op === "*" ? value * right : value / right;
            }
            return value;
        }

        // unary := ("+" | "-") unary | percent
        function parseUnary() {
            if (peekType() === "-" || peekType() === "+") {
                const op = take().type;
                const value = parseUnary();
                return op === "-" ? -value : value;
            }
            return parsePercent();
        }

        // percent := primary "%"*
        function parsePercent() {
            let value = parsePrimary();
            while (peekType() === "%") {
                take();
                value = value / 100;
            }
            return value;
        }

        // primary := number | "(" expression ")"
        function parsePrimary() {
            const type = peekType();

            if (type === "num") {
                return take().value;
            }

            if (type === "(") {
                take();
                const value = parseExpression();
                if (peekType() !== ")") {
                    throw new Error("Missing closing bracket )");
                }
                take();
                return value;
            }

            if (type === null) {
                throw new Error("Calculation is incomplete");
            }

            throw new Error("Invalid calculation");
        }

        const result = parseExpression();
        if (pos !== tokens.length) {
            throw new Error("Invalid calculation");
        }
        return result;
    }

    /* ---------- Speech output ---------- */

    function speakInBrowser(text) {
        try {
            if (!("speechSynthesis" in window) || !window.SpeechSynthesisUtterance) return;
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = "en-US";
            utterance.rate = 0.9;
            window.speechSynthesis.speak(utterance);
        } catch (error) {
            console.error(error);
        }
    }

    function speak(text) {
        const tts = window.TTS;

        if (tts && typeof tts.speak === "function") {
            try {
                const promise = tts.speak(
                    { text: text, locale: "en-US", rate: 0.9 },
                    function () {},
                    function () { speakInBrowser(text); }
                );
                if (promise && typeof promise.catch === "function") {
                    promise.catch(function () {});
                }
                return;
            } catch (error) {
                // fall back to the browser voice below
            }
        }

        speakInBrowser(text);
    }

    /* ---------- Calculator logic ---------- */

    function currentNumber() {
        return expression.split(/[+\-*\/%()]/).pop();
    }

    function openBrackets() {
        return expression.split("(").length - expression.split(")").length;
    }

    function addDigit(key) {
        const last = expression.slice(-1);

        if (last === ")" || last === "%") expression += "*";

        if (key === ".") {
            const number = currentNumber();
            if (number.indexOf(".") !== -1) return;
            if (number === "") expression += "0";
        }

        expression += key;
    }

    function addOperator(key) {
        if (expression === "") {
            if (key === "-") expression = "-";
            return;
        }

        if (expression === "-") return;

        const last = expression.slice(-1);

        if (key === "%") {
            if (/[0-9)%]/.test(last)) expression += "%";
            return;
        }

        if (last === "(") {
            if (key === "-") expression += "-";
            return;
        }

        if (last === "%") {
            expression += key;
            return;
        }

        if (/[+\-*\/]/.test(last)) {
            if (key === "-") {
                if (last !== "-") expression += "-";
                return;
            }
            const before = expression.slice(-2, -1);
            if (last === "-" && /[+\-*\/]/.test(before)) {
                expression = expression.slice(0, -2) + key;
            } else {
                expression = expression.slice(0, -1) + key;
            }
            return;
        }

        expression += key;
    }

    function pressKey(key) {
        if (errorShown) {
            errorShown = false;
            resultText = "0";
        }

        if (justCalculated) {
            justCalculated = false;
            if (OPERATORS.indexOf(key) === -1) {
                // typing a number or bracket after "=" starts a new calculation
                expression = "";
                resultText = "0";
            }
        }

        if (OPERATORS.indexOf(key) !== -1) {
            addOperator(key);
        } else if (key === "(") {
            if (/[0-9.)%]/.test(expression.slice(-1))) expression += "*";
            expression += "(";
        } else if (key === ")") {
            if (openBrackets() > 0 && /[0-9)%]/.test(expression.slice(-1))) {
                expression += ")";
            }
        } else {
            addDigit(key);
        }

        renderDisplay();
    }

    function deleteLast() {
        if (errorShown) {
            errorShown = false;
            resultText = "0";
        }
        expression = expression.slice(0, -1);
        justCalculated = false;
        renderDisplay();
    }

    function clearAll() {
        expression = "";
        resultText = "0";
        lastFormula = "";
        justCalculated = false;
        errorShown = false;
        if (!listening) setStatus(DEFAULT_STATUS);
        renderDisplay();
    }

    function calculate() {
        if (!expression || justCalculated) return;

        const formula = prettify(expression);
        let answer;

        try {
            answer = formatNumber(evaluate(expression));
        } catch (error) {
            errorShown = true;
            setStatus(error.message || "Invalid calculation");
            renderDisplay();
            return;
        }

        lastFormula = formula;
        resultText = answer;
        expression = answer;
        justCalculated = true;
        errorShown = false;

        addToHistory(formula, answer);
        renderDisplay();
        speak("The answer is " + spokenNumber(answer));
    }

    function renderDisplay() {
        formulaEl.textContent = justCalculated ? lastFormula : (prettify(expression) || "0");
        resultEl.textContent = errorShown ? "Error" : resultText;
        resultEl.classList.toggle("error", errorShown);
    }

    function addToHistory(formula, answer) {
        const item = document.createElement("div");
        item.className = "history-item";

        const left = document.createElement("span");
        left.textContent = formula;

        const right = document.createElement("span");
        right.textContent = answer;

        item.append(left, right);
        historyList.prepend(item);

        const empty = historyList.querySelector(".empty-history");
        if (empty) empty.remove();

        while (historyList.children.length > 10) {
            historyList.lastElementChild.remove();
        }
    }

    /* ---------- Voice: understanding what was said ---------- */

    // Step 1: tidy the raw sentence from the speech recognizer
    function normalizeSpeech(spoken) {
        let text = String(spoken).toLowerCase();

        text = text.replace(/×/g, " * ").replace(/÷/g, " / ").replace(/[−–—]/g, " - ");
        text = text.replace(/(\d),(?=\d{3}\b)/g, "$1");     // "1,000,000" -> "1000000"
        text = text.replace(/,/g, " ");

        // "2 billion" -> "2000000000", "1.5 million" -> "1500000"
        text = text.replace(/(\d+(?:\.\d+)?)\s*(hundred|thousand|million|billion|trillion)s?\b/g,
            function (_, number, scale) {
                return String(Number((parseFloat(number) * SCALE_VALUES[scale]).toFixed(6)));
            });

        text = text.replace(/\.(?=\s|$)/g, " ");            // full stop at the end of a sentence
        text = text.replace(/([a-z])-([a-z])/g, "$1 $2");   // "twenty-five" -> "twenty five"
        text = text.replace(/[^a-z0-9.+\-*\/%()\s]/g, " "); // drop apostrophes, question marks, etc.

        return text;
    }

    // Step 2: replace spoken phrases with symbols, then split into pieces
    function splitSpeech(spoken) {
        let text = normalizeSpeech(spoken);

        SPOKEN_SYMBOLS.forEach(function (rule) {
            text = text.replace(rule[0], rule[1]);
        });

        text = text.replace(/([+\-*\/%()])/g, " $1 ");
        return text.split(/\s+/).filter(Boolean);
    }

    // Step 3: label each piece as a number, operator, number word, or something to ignore
    function classify(word) {
        if (/^(\d+\.?\d*|\.\d+)$/.test(word)) return { kind: "digits", text: word };
        if (/^[+\-*\/%]$/.test(word)) return { kind: "op", text: word };
        if (word === ".") return { kind: "point" };
        if (word === "(") return { kind: "open" };
        if (word === ")") return { kind: "close" };
        if (word === "and") return { kind: "and" };
        if (has(NUMBER_WORDS, word)) return { kind: "word", value: NUMBER_WORDS[word] };
        if (has(SOUNDALIKE_NUMBERS, word)) return { kind: "sound", value: SOUNDALIKE_NUMBERS[word] };
        return { kind: "skip" };
    }

    // Finds the nearest piece on one side that isn't being ignored
    function neighbour(tokens, index, step) {
        for (let i = index + step; i >= 0 && i < tokens.length; i += step) {
            if (tokens[i].kind !== "skip") return tokens[i];
        }
        return null;
    }

    // Step 4: decide what the unclear words mean, using the words around them
    function readSpeech(spoken) {
        const tokens = splitSpeech(spoken).map(classify);

        tokens.forEach(function (token, i) {
            if (token.kind === "sound") {
                // "to" is only "two" when it sits where a number belongs: "to plus to"
                const before = neighbour(tokens, i, -1);
                const after = neighbour(tokens, i, 1);
                const startsAtOperand = !before || before.kind === "op" || before.kind === "open";
                const endsAtOperand = !after || after.kind === "op" || after.kind === "close";

                tokens[i] = startsAtOperand && endsAtOperand
                    ? { kind: "word", value: token.value }
                    : { kind: "skip" };
            } else if (token.kind === "and") {
                // "one hundred and five" is one number; elsewhere "and" separates numbers
                const before = neighbour(tokens, i, -1);
                const insideNumber = before && before.kind === "word" && before.value >= 100;
                tokens[i] = insideNumber ? { kind: "skip" } : { kind: "break" };
            }
        });

        // Join neighbouring number words into one number and drop the ignored words
        const items = [];
        let run = [];

        function endRun() {
            if (run.length) items.push({ kind: "digits", text: wordsToDigits(run) });
            run = [];
        }

        tokens.forEach(function (token) {
            if (token.kind === "skip") return;

            if (token.kind === "word") {
                run.push(token);
                return;
            }

            endRun();
            if (token.kind !== "break") items.push(token);
        });
        endRun();

        return items;
    }

    // "twenty five" -> "25", "one two three" -> "123", "one billion" -> "1000000000"
    function wordsToDigits(run) {
        const hasBigUnit = run.some(function (token) {
            return token.value >= 100;
        });

        if (hasBigUnit) {
            let total = 0;
            let part = 0;

            run.forEach(function (token) {
                if (token.value === 100) {
                    part = (part || 1) * 100;
                } else if (token.value >= 1000) {
                    total += (part || 1) * token.value;
                    part = 0;
                } else {
                    part += token.value;
                }
            });

            return String(total + part);
        }

        let digits = "";

        for (let i = 0; i < run.length; i++) {
            const current = run[i].value;
            const next = run[i + 1];

            if (current >= 20 && current < 100 && next && next.value < 10) {
                digits += String(current + next.value);   // "twenty five" -> 25
                i++;
            } else {
                digits += String(current);
            }
        }

        return String(Number(digits));
    }

    // Step 5: join the pieces into a calculator expression such as "25+10".
    // Returns "" or null when the pieces can't form a single calculation.
    function assemble(items) {
        let text = "";
        let prev = "start";   // what the previous piece was

        for (let index = 0; index < items.length; index++) {
            const item = items[index];

            if (item.kind === "digits") {
                if (prev === "digits") return null;                 // two numbers in a row
                if (prev === "dot") {
                    if (item.text.indexOf(".") !== -1) return null;
                    text += item.text;
                } else {
                    if (prev === "close" || prev === "percent") text += "*";
                    text += item.text;
                }
                prev = "digits";
            } else if (item.kind === "point") {
                const next = items[index + 1];
                if (prev === "dot" || !next || next.kind !== "digits") return null;

                if (prev === "digits") {
                    text += ".";
                } else {
                    if (prev === "close" || prev === "percent") text += "*";
                    text += "0.";
                }
                prev = "dot";
            } else if (item.kind === "op") {
                // a calculation can't start with +, *, / or %: "plus ten" means the first number was lost
                if (prev === "start" && item.text !== "-") return null;
                text += item.text;
                prev = item.text === "%" ? "percent" : "op";
            } else if (item.kind === "open") {
                if (prev === "digits" || prev === "close" || prev === "percent") text += "*";
                text += "(";
                prev = "open";
            } else if (item.kind === "close") {
                text += ")";
                prev = "close";
            }
        }

        return text;
    }

    // Turns one spoken sentence into a calculation, or null if it isn't one
    function speechToExpression(spoken) {
        const built = assemble(readSpeech(spoken));
        if (!built) return null;

        try {
            evaluate(built);
            return built;
        } catch (error) {
            // dividing by zero is still a calculation; the calculator shows it as an error
            return error.message === DIVIDE_BY_ZERO ? built : null;
        }
    }

    // True when the sentence stops in the middle, such as "one billion plus"
    function endsIncomplete(spoken) {
        const items = readSpeech(spoken);
        const last = items[items.length - 1];
        if (!last) return false;

        return last.kind === "open" ||
            last.kind === "point" ||
            (last.kind === "op" && last.text !== "%");
    }

    // Tries every guess and keeps the best calculation.
    // A guess with an operator ("5 plus 3") beats a bare number ("5").
    function pickCalculation(guesses) {
        let best = null;

        guesses.forEach(function (spoken) {
            const found = speechToExpression(spoken);
            if (!found) return;

            const hasOperator = /[+\-*\/%]/.test(found.replace(/^-/, ""));
            if (!best || (hasOperator && !best.hasOperator)) {
                best = { expression: found, heard: spoken, hasOperator: hasOperator };
            }
        });

        return best;
    }

    function handleSpokenGuesses(guesses) {
        const heard = (guesses || [])
            .map(function (text) { return String(text).trim(); })
            .filter(Boolean);

        if (!heard.length) {
            setStatus("No speech detected.");
            return;
        }

        const best = pickCalculation(heard);

        if (!best) {
            setStatus(endsIncomplete(heard[0])
                ? 'I heard "' + heard[0] + '", but the calculation isn\'t finished. Say the last number, like "nine million".'
                : 'I heard "' + heard[0] + '", but I couldn\'t make a calculation from it. Try "twenty five plus ten".');
            return;
        }

        setStatus('Heard: "' + best.heard + '"');
        expression = best.expression;
        justCalculated = false;
        errorShown = false;
        renderDisplay();
        calculate();
    }

    // Joins the phrases heard so far into whole sentences. The first guess of each
    // phrase goes together, then the second guess of each, and so on.
    function joinSegments(segments) {
        const sentences = [];

        for (let k = 0; k < MAX_GUESSES; k++) {
            const sentence = segments.map(function (guesses) {
                return guesses[k] || guesses[0];
            }).join(" ").trim();

            if (sentence && sentences.indexOf(sentence) === -1) {
                sentences.push(sentence);
            }
        }

        return sentences;
    }

    /* ---------- Voice: listening ---------- */

    let phoneLanguage = "";           // the language the phone's recognizer uses (chosen once)

    // True only when running as an installed app on a real phone (Android or iOS).
    // "cordova run browser" and Live Server must use the browser's own speech recognition.
    function isPhoneApp() {
        const platform = window.cordova && window.cordova.platformId;
        return platform === "android" || platform === "ios";
    }

    // The phone's speech plugin, or null when this isn't a phone app
    function getVoicePlugin() {
        if (!isPhoneApp()) return null;
        return (window.plugins && window.plugins.speechRecognition) || null;
    }

    function cleanGuesses(list) {
        return (list || [])
            .map(function (text) { return String(text).trim(); })
            .filter(Boolean);
    }

    // Stops any spoken answer, so the microphone doesn't hear it
    function stopSpeaking() {
        try {
            if (window.TTS && typeof window.TTS.stop === "function") window.TTS.stop();
        } catch (error) {
            // nothing was speaking
        }
        try {
            if ("speechSynthesis" in window) window.speechSynthesis.cancel();
        } catch (error) {
            // nothing was speaking
        }
    }

    // Tapping the mic starts listening, or finishes early if it is already listening
    function startVoice() {
        if (listening) {
            if (stopActiveSession) stopActiveSession();
            return;
        }

        setListening(true);
        setStatus("Getting ready…");
        stopSpeaking();

        // A short pause so the spoken answer has stopped before the microphone opens
        setTimeout(function () {
            const plugin = getVoicePlugin();

            if (plugin) {
                startPluginVoice(plugin);
            } else if (isPhoneApp()) {
                // Inside the phone app the browser's voice doesn't work, so say what's missing
                finishListening(PLUGIN_MISSING_MESSAGE);
            } else {
                startBrowserVoice();
            }
        }, START_DELAY_MS);
    }

    // Picks the first phone language that the recognizer supports (chosen once)
    function choosePhoneLanguage(plugin, done) {
        if (phoneLanguage) {
            done();
            return;
        }

        phoneLanguage = PHONE_LANGUAGES[PHONE_LANGUAGES.length - 1];   // default: the last entry

        if (typeof plugin.getSupportedLanguages !== "function") {
            done();
            return;
        }

        plugin.getSupportedLanguages(function (supported) {
            const list = (supported || []).map(function (tag) {
                return String(tag).replace("_", "-").toLowerCase();
            });

            const found = PHONE_LANGUAGES.find(function (tag) {
                return list.indexOf(tag.toLowerCase()) !== -1;
            });

            if (found) phoneLanguage = found;
            done();
        }, function () {
            done();
        });
    }

    // Turns the plugin's error text into a message the user can act on
    function pluginErrorMessage(error) {
        const raw = error && error.message ? error.message : String(error);
        const text = raw.toLowerCase();

        if (text.indexOf("no match") !== -1 || text.indexOf("understand") !== -1) {
            return "I didn't catch that. Speak clearly, a little closer to the phone, and try again.";
        }
        if (text.indexOf("no speech") !== -1 || text.indexOf("speech timeout") !== -1) {
            return "No speech detected. Tap the mic and start speaking right away.";
        }
        if (text.indexOf("busy") !== -1) {
            return "Voice is busy. Wait a second and tap the mic again.";
        }
        if (text.indexOf("network") !== -1 || text.indexOf("server") !== -1) {
            return "Speech service unavailable. Check your internet connection, or download the offline English voice pack in the Google app's voice settings.";
        }
        if (text.indexOf("permission") !== -1) {
            return PERMISSION_MESSAGE;
        }
        if (text.indexOf("not available") !== -1 || text.indexOf("not supported") !== -1) {
            return NOT_AVAILABLE_MESSAGE;
        }
        console.error("Voice error:", raw);
        return "Voice recognition failed. Try again.";
    }

    // Shows the result of a listening session, on the phone or in the browser
    function finishVoice(segments, problem) {
        setListening(false);
        stopActiveSession = null;

        const sentences = joinSegments(segments);
        if (sentences.length) {
            handleSpokenGuesses(sentences);
        } else {
            setStatus(problem || "No speech detected.");
        }
    }

    // True when the phrases heard so far are not a finished calculation yet
    function needsMoreSpeech(sentences) {
        if (!sentences.length) return false;

        const best = pickCalculation(sentences);
        if (!best) return endsIncomplete(sentences[0]);

        // a lone number such as "twenty five" may still have "plus ten" to come
        return !best.hasOperator;
    }

    // On a phone: the recognizer stops at every pause, so listen again
    // until the calculation is complete (or the user taps the mic to finish)
    function startPluginVoice(plugin) {
        const segments = [];          // each heard phrase, with its guesses
        let round = 0;
        let stopRequested = false;
        let finished = false;

        function finish(problem) {
            if (finished) return;
            finished = true;
            finishVoice(segments, problem);
        }

        function listenRound() {
            if (finished) return;

            if (stopRequested) {
                finish("");
                return;
            }

            round++;
            setListening(true);
            setStatus(round === 1
                ? "Listening… speak now."
                : "Still listening… say the rest, or tap the mic to finish.");

            plugin.startListening(
                function (matches) {
                    const guesses = cleanGuesses(matches);
                    if (guesses.length) segments.push(guesses);

                    const keepListening = guesses.length > 0 &&
                        !stopRequested &&
                        round < MAX_ROUNDS &&
                        needsMoreSpeech(joinSegments(segments));

                    if (keepListening) {
                        setTimeout(listenRound, ROUND_GAP_MS);
                    } else {
                        finish("");
                    }
                },
                function (error) {
                    console.error("Speech error:", error);
                    // use the phrases already heard; otherwise explain the problem
                    finish(segments.length ? "" : pluginErrorMessage(error));
                },
                {
                    language: phoneLanguage,
                    matches: MAX_GUESSES,
                    prompt: "Speak your calculation",
                    showPopup: false
                }
            );
        }

        function askPermission() {
            plugin.hasPermission(function (granted) {
                if (granted) {
                    listenRound();
                } else {
                    plugin.requestPermission(listenRound, function () {
                        finish(PERMISSION_MESSAGE);
                    });
                }
            }, function (error) {
                finish(pluginErrorMessage(error));
            });
        }

        // Tapping the mic again: stop the recognizer and use what was heard
        stopActiveSession = function () {
            if (finished) return;
            stopRequested = true;
            setStatus("Working out your calculation…");

            try {
                plugin.stopListening(function () {}, function () {});
            } catch (error) {
                // the recognizer may already be idle
            }

            // in case the phone never reports back, finish with what was heard
            setTimeout(function () { finish(""); }, 2000);
        };

        setListening(true);
        setStatus("Checking voice…");

        choosePhoneLanguage(plugin, function () {
            if (typeof plugin.isRecognitionAvailable !== "function") {
                askPermission();
                return;
            }

            plugin.isRecognitionAvailable(function (available) {
                if (available) {
                    askPermission();
                } else {
                    finish(NOT_AVAILABLE_MESSAGE);
                }
            }, function (error) {
                finish(pluginErrorMessage(error));
            });
        });
    }

    /* ---------- Browser voice (Chrome, Edge, or a phone browser) ---------- */

    function startBrowserVoice() {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

        if (!Recognition) {
            finishListening("Voice isn't supported in this browser. Try Chrome or Edge.");
            return;
        }

        setListening(true);
        setStatus("Checking microphone…");

        // Ask for the microphone first, so a block shows a clear message
        askForMicrophone(
            function () {
                // a short pause lets the microphone be released before recognition takes it
                setTimeout(function () {
                    runRecognizer(Recognition);
                }, 300);
            },
            function (error) {
                finishListening(describeMicError(error));
            }
        );
    }

    function askForMicrophone(onAllowed, onBlocked) {
        const media = navigator.mediaDevices;

        if (!media || typeof media.getUserMedia !== "function") {
            onAllowed();
            return;
        }

        media.getUserMedia({ audio: true }).then(function (stream) {
            stream.getTracks().forEach(function (track) {
                track.stop();
            });
            onAllowed();
        }, onBlocked);
    }

    function describeMicError(error) {
        const name = error && error.name;

        if (name === "NotAllowedError" || name === "SecurityError") {
            return "Microphone is blocked. Allow it for this site (lock icon in the address bar) and in your device settings.";
        }
        if (name === "NotFoundError") {
            return "No microphone was found. Check that one is connected.";
        }
        if (name === "NotReadableError") {
            return "The microphone is being used by another app. Close it and try again.";
        }
        return "Couldn't access the microphone. Try again.";
    }

    // Turns a browser speech error code into a message the user can act on
    function browserErrorMessage(code) {
        if (has(SPEECH_ERRORS, code)) return SPEECH_ERRORS[code];

        if (code === "service-not-allowed") {
            return "The browser refused its speech service (service-not-allowed). Check chrome://policy for speech settings, or try Microsoft Edge to compare.";
        }
        if (code === "language-not-supported") {
            return "This browser can't recognize " + VOICE_LANGUAGE + ". Change VOICE_LANGUAGE in index.js.";
        }
        return "Voice recognition failed (" + (code || "unknown error") + "). Try again.";
    }

    // The browser's recognizer keeps listening through short pauses by itself
    function runRecognizer(Recognition) {
        const recognizer = new Recognition();
        const segments = [];          // each finished phrase, with its guesses
        let silenceTimer = null;
        let limitTimer = null;
        let stopping = false;
        let ended = false;
        let extended = false;         // an unfinished sentence gets one extra wait
        let problem = "";             // an error to show if nothing was heard

        recognizer.lang = VOICE_LANGUAGE;
        recognizer.continuous = true;          // keep listening through short pauses
        recognizer.interimResults = true;      // show words while the user is speaking
        recognizer.maxAlternatives = MAX_GUESSES;

        function endSession() {
            if (ended) return;
            ended = true;
            clearTimeout(silenceTimer);
            clearTimeout(limitTimer);
            finishVoice(segments, problem);
        }

        function stop() {
            if (stopping) return;
            stopping = true;
            clearTimeout(silenceTimer);
            clearTimeout(limitTimer);
            try {
                recognizer.stop();
            } catch (error) {
                // already stopped
            }
            // in case the browser never reports that it has ended
            setTimeout(endSession, 2000);
        }

        function restartSilenceTimer() {
            if (stopping) return;
            clearTimeout(silenceTimer);
            silenceTimer = setTimeout(onSilence, SILENCE_MS);
        }

        function onSilence() {
            const sentences = joinSegments(segments);

            // "one billion plus" or a lone "twenty five" may have more coming: wait a little longer
            const waitForMore = sentences.length &&
                !extended &&
                (endsIncomplete(sentences[0]) || needsMoreSpeech(sentences));

            if (waitForMore) {
                extended = true;
                setStatus("Still listening… say the rest of the calculation.");
                restartSilenceTimer();
                return;
            }

            stop();
        }

        recognizer.onstart = function () {
            setStatus("Listening… speak now. Tap the mic when you're done.");
            limitTimer = setTimeout(stop, MAX_LISTEN_MS);
        };

        recognizer.onresult = function (event) {
            extended = false;
            restartSilenceTimer();

            let hearingNow = "";

            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i];

                if (result.isFinal) {
                    const guesses = [];
                    for (let j = 0; j < result.length; j++) {
                        guesses.push(result[j].transcript);
                    }
                    segments.push(guesses);
                } else {
                    hearingNow += result[0].transcript;
                }
            }

            const heardSoFar = joinSegments(segments)[0] || "";
            const live = (heardSoFar + " " + hearingNow).trim();
            if (live) setStatus('Hearing: "' + live + '"');
        };

        recognizer.onerror = function (event) {
            if (event.error === "aborted") return;

            console.error("Speech error:", event.error);
            problem = browserErrorMessage(event.error);
        };

        recognizer.onend = endSession;

        stopActiveSession = stop;

        try {
            setListening(true);
            setStatus("Starting microphone…");
            recognizer.start();
        } catch (error) {
            stopActiveSession = null;
            finishListening("Voice recognition could not start. Try again.");
        }
    }


    /* ---------- Input handlers ---------- */

    function onKeyDown(event) {
        if (event.ctrlKey || event.metaKey || event.altKey) return;

        const key = event.key;

        if (/^[0-9+\-*\/%.()]$/.test(key)) {
            event.preventDefault();
            pressKey(key);
        } else if (key === "Enter" || key === "=") {
            event.preventDefault();
            calculate();
        } else if (key === "Backspace") {
            event.preventDefault();
            deleteLast();
        } else if (key === "Escape") {
            clearAll();
        }
    }

    /* ---------- Setup ---------- */

    function init() {
        formulaEl = document.getElementById("expression");
        resultEl = document.getElementById("result");
        micBtn = document.getElementById("micBtn");
        statusEl = document.getElementById("voiceStatus");
        historyList = document.getElementById("historyList");

        document.querySelectorAll(".btn").forEach(function (button) {
            button.addEventListener("click", function () {
                const action = button.dataset.action;

                if (action === "clear") {
                    clearAll();
                } else if (action === "delete") {
                    deleteLast();
                } else if (action === "calculate") {
                    calculate();
                } else if (button.dataset.value) {
                    pressKey(button.dataset.value);
                }
            });
        });

        micBtn.addEventListener("click", startVoice);

        document.querySelectorAll(".example").forEach(function (button) {
            button.addEventListener("click", function () {
                handleSpokenGuesses([button.dataset.command]);
            });
        });

        document.getElementById("clearHistory").addEventListener("click", function () {
            historyList.innerHTML = "";
            const empty = document.createElement("p");
            empty.className = "empty-history";
            empty.textContent = "No calculations yet.";
            historyList.appendChild(empty);
        });

        document.addEventListener("keydown", onKeyDown);

        renderDisplay();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();