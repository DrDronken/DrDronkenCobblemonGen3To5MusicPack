
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ZipArchive } = require("archiver");
const YAML = require("yaml");

// ============================================================
// ARGUMENTS
// ============================================================

const mode = process.argv[2];

if (!["--high", "--low", "--all"].includes(mode)) {
	console.error(
		"Usage: node index.js --high | --low | --all"
	);
	process.exit(1);
}

// ============================================================
// PATHS
// ============================================================

const packDir = path.join(__dirname, "pokemon-music-datapack");
const musicDir = path.join(packDir, "music");

const reactiveMusicYaml = path.join(
	packDir,
	"ReactiveMusic.yaml"
);

const packPng = path.join(packDir, "pack.png");
const packMcmeta = path.join(packDir, "pack.mcmeta");

if (!fs.existsSync(reactiveMusicYaml)) {
	throw new Error("ReactiveMusic.yaml not found");
}

// ============================================================
// READ YAML
// ============================================================

const config = YAML.parse(
	fs.readFileSync(reactiveMusicYaml, "utf8")
);

const version = config.version;

if (!version) {
	throw new Error("No version specified in ReactiveMusic.yaml");
}

// Collect all referenced music files
const uniqueFiles = [
	...new Set(
		(config.entries ?? []).flatMap(entry => {
			if (Array.isArray(entry.songs)) {
				return entry.songs;
			}

			if (typeof entry.songs === "string") {
				return [entry.songs];
			}

			return [];
		})
	)
];

console.log(`Found ${uniqueFiles.length} unique files`);
console.log(`Pack version: ${version}`);

// ============================================================
// ARCHIVE CREATION
// ============================================================

async function createArchive(quality) {

	const isHigh = quality === "high";

	const qualityCode = isHigh ? "HQ" : "LQ";

	const qualityName = isHigh
		? "High Quality"
		: "Low Quality";

	console.log(`\nCreating ${qualityCode} pack...`);

	const outputZip = path.join(
		__dirname,
		`DrDrunkCobblemonGeneration3to5MusicPack (${version}, ${qualityCode}).zip`
	);

	const output = fs.createWriteStream(outputZip);

	const archive = new ZipArchive({
		zlib: { level: 9 }
	});

	archive.on("error", err => {
		output.destroy(err);
	});

	archive.pipe(output);

	// --------------------------------------------------------
	// REACTIVE MUSIC METADATA
	// --------------------------------------------------------

	const packConfig = {
		...config,
		name: `${config.name} (${qualityName})`
	};

	archive.append(
		YAML.stringify(packConfig),
		{
			name: "ReactiveMusic.yaml"
		}
	);

	// --------------------------------------------------------
	// PACK ICON
	// --------------------------------------------------------

	if (fs.existsSync(packPng)) {
		archive.file(packPng, {
			name: "pack.png"
		});
	} else {
		console.warn("Warning: pack.png missing");
	}

	// --------------------------------------------------------
	// PACK.MCMETA
	// --------------------------------------------------------

	if (fs.existsSync(packMcmeta)) {
		archive.file(packMcmeta, {
			name: "pack.mcmeta"
		});
	} else {
		console.warn("Warning: pack.mcmeta missing");
	}

	// --------------------------------------------------------
	// MUSIC FILES
	// --------------------------------------------------------

	let added = 0;
	let missing = 0;

	for (let i = 0; i < uniqueFiles.length; i++) {

		const file = uniqueFiles[i];
		const filename = `${file}.mp3`;

		const fullPath = path.join(
			musicDir,
			filename
		);

		if (!fs.existsSync(fullPath)) {
			console.warn(`Missing: ${filename}`);
			missing++;
			continue;
		}

		console.log(
			`[${i + 1}/${uniqueFiles.length}] ${filename}`
		);

		// ----------------------------------------------------
		// HIGH QUALITY: Original MP3
		// ----------------------------------------------------

		if (isHigh) {

			archive.file(fullPath, {
				name: `music/${filename}`
			});

		}

		// ----------------------------------------------------
		// LOW QUALITY: 128 KBPS VBR
		// ----------------------------------------------------

		else {
			const ffmpeg = spawn("ffmpeg", [
				"-hide_banner",
				"-loglevel", "error",
				"-i", fullPath,
				"-vn",
				"-codec:a", "libmp3lame",
				"-q:a", "7",
				"-f", "mp3",
				"pipe:1"
			], {
				stdio: ["ignore", "pipe", "pipe"]
			});

			let stderr = "";

			ffmpeg.stderr.on("data", chunk => {
				stderr += chunk.toString();
			});

			// Stream converted audio directly into ZIP.
			// No intermediate files are created.

			archive.append(ffmpeg.stdout, {
				name: `music/${filename}`
			});

			await new Promise((resolve, reject) => {

				ffmpeg.on("error", reject);

				ffmpeg.on("close", code => {

					if (code === 0) {
						resolve();
					} else {
						reject(
							new Error(
								`FFmpeg failed on ${filename}:\n${stderr}`
							)
						);
					}

				});

			});

		}

		added++;
	}

	// --------------------------------------------------------
	// FINISH
	// --------------------------------------------------------

	await archive.finalize();

	await new Promise((resolve, reject) => {

		output.on("close", resolve);
		output.on("error", reject);

	});

	console.log("\n================================");
	console.log(`Created: ${outputZip}`);
	console.log(`Added: ${added}`);
	console.log(`Missing: ${missing}`);
	console.log(`ZIP size: ${archive.pointer()} bytes`);
	console.log("================================");
}

// ============================================================
// EXECUTION
// ============================================================

async function main() {

	try {

		if (mode === "--high" || mode === "--all") {
			await createArchive("high");
		}

		if (mode === "--low" || mode === "--all") {
			await createArchive("low");
		}

		console.log("\nExport completed successfully!");

	} catch (err) {

		console.error("\nExport failed:");
		console.error(err);

		process.exitCode = 1;

	}

}

main();
