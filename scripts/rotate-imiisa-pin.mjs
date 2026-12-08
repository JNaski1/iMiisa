import fs from "node:fs";

const configSource = fs.readFileSync(new URL("../src/lib/supabase.ts", import.meta.url), "utf8");
const supabaseUrl = configSource.match(/supabaseUrl\s*=\s*"([^"]+)"/)?.[1];
const supabaseAnonKey = configSource.match(/supabaseAnonKey\s*=\s*"([^"]+)"/)?.[1];

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Supabase public configuration could not be read.");
}

function promptHidden(label) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
      reject(new Error("PIN-vaihto vaatii interaktiivisen terminaalin."));
      return;
    }

    let value = "";
    process.stdout.write(label);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const finish = (error) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      const text = chunk.toString("utf8");
      for (const character of text) {
        if (character === "\u0003") {
          finish(new Error("PIN-vaihto peruutettu."));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish();
          return;
        }
        if (character === "\u007f" || character === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        value += character;
        process.stdout.write("*");
      }
    };

    process.stdin.on("data", onData);
  });
}

async function main() {
  const rotationSecret = await promptHidden("PIN-vaihdon salaisuus: ");
  const newPin = await promptHidden("Uusi kuusinumeroinen PIN: ");
  const confirmedPin = await promptHidden("Vahvista PIN: ");

  if (!/^\d{6}$/.test(newPin)) {
    throw new Error("PIN-koodin pitää olla kuusi numeroa.");
  }
  if (newPin !== confirmedPin) {
    throw new Error("PIN-koodit eivät täsmää.");
  }

  const response = await fetch(`${supabaseUrl}/functions/v1/imiisa-api`, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      "Content-Type": "application/json",
      "x-imiisa-rotation-secret": rotationSecret,
    },
    body: JSON.stringify({ operation: "rotate-pin", newPin }),
  });
  const result = await response.json();
  if (!response.ok || result.error) {
    throw new Error(result.error?.message ?? "PIN-koodin vaihtaminen epäonnistui.");
  }
  console.log(`PIN vaihdettu ${result.data.rotatedCount} vauvalle. Kaikki vanhat istunnot on mitätöity.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
