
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
	console.error("Usage: node index.js --high | --low | --all");
	process.exit(1);
}

// ============================================================
// CONFIGURATION
// ============================================================

const CONCURRENCY = 8;
const FFMPEG_THREADS = 1;

const QUALITY = {
	high: 2,
	low: 7
};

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
console.log(`FFmpeg workers: ${CONCURRENCY}`);
console.log(`FFmpeg threads per worker: ${FFMPEG_THREADS}`);

// ============================================================
// AUDIO ENCODING
// ============================================================

function encodeTrack(fullPath, filename, quality, archive) {

	return new Promise((resolve, reject) => {

		const ffmpeg = spawn("ffmpeg", [
			"-hide_banner",
			"-loglevel", "error",

			// Input
			"-i", fullPath,

			// Audio only: exclude artwork and other streams
			"-map", "0:a:0",
			"-map_metadata", "-1",
			"-map_chapters", "-1",

			"-vn",
			"-sn",
			"-dn",

			// Encoder threading
			"-threads", String(FFMPEG_THREADS),

			// MP3 encoding
			"-codec:a", "libmp3lame",
			"-q:a", String(quality),

			// Disable ID3 tags
			"-write_id3v2", "0",
			"-write_id3v1", "0",

			// Output
			"-f", "mp3",
			"pipe:1"

		], {
			stdio: ["ignore", "pipe", "pipe"]
		});

		let stderr = "";
		let settled = false;

		ffmpeg.stderr.on("data", chunk => {
			stderr += chunk.toString();
		});

		// Stream directly into ZIP
		archive.append(ffmpeg.stdout, {
			name: `music/${filename}`
		});

		ffmpeg.on("error", error => {
			if (settled) return;
			settled = true;
			reject(error);
		});

		ffmpeg.on("close", code => {
			if (settled) return;
			settled = true;

			if (code === 0) {
				resolve();
			} else {
				reject(
					new Error(
						`FFmpeg failed on ${filename} (exit ${code}):\n${stderr}`
					)
				);
			}
		});
	});
}

// ============================================================
// CONCURRENT WORKER POOL
// ============================================================

async function processTracks(files, quality, archive) {

	let nextIndex = 0;
	let added = 0;
	let missing = 0;
	let failed = 0;

	const errors = [];

	async function worker(workerId) {

		while (true) {

			const index = nextIndex++;

			if (index >= files.length) {
				return;
			}

			const file = files[index];
			const filename = `${file}.mp3`;

			const fullPath = path.join(musicDir, filename);

			if (!fs.existsSync(fullPath)) {
				console.warn(`Missing: ${filename}`);
				missing++;
				continue;
			}

			console.log(
				`[Worker ${workerId}] [${index + 1}/${files.length}] ${filename}`
			);

			try {

				await encodeTrack(
					fullPath,
					filename,
					quality,
					archive
				);

				added++;

			} catch (error) {

				failed++;
				errors.push({
					filename,
					message: error.message
				});

				console.error(
					`[Worker ${workerId}] FAILED: ${filename}`
				);
			}
		}
	}

	const workerCount = Math.min(CONCURRENCY, files.length);

	await Promise.all(
		Array.from(
			{ length: workerCount },
			(_, i) => worker(i + 1)
		)
	);

	return {
		added,
		missing,
		failed,
		errors
	};
}

// ============================================================
// ARCHIVE CREATION
// ============================================================

async function createArchive(qualityName) {

	const isHigh = qualityName === "high";

	const qualityCode = isHigh ? "Deluxe" : "Standard";

	const qualityLabel = isHigh
		? "Deluxe Version"
		: "Standard Version";

	const quality = QUALITY[qualityName];

	console.log(`\nCreating ${qualityCode} pack...`);
	console.log(`VBR preset: ${quality}`);
	console.log(`Concurrent workers: ${CONCURRENCY}`);

	const outputZip = path.join(
		__dirname,
		`DrDrunkCobblemonGeneration3to5MusicPack (${version}, ${qualityCode}).zip`
	);

	const output = fs.createWriteStream(outputZip);

	const archive = new ZipArchive({
		zlib: {
			level: 9
		}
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
		name: `${config.name} (${qualityLabel})`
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

	const result = await processTracks(
		uniqueFiles,
		quality,
		archive
	);

	// --------------------------------------------------------
	// FINISH
	// --------------------------------------------------------

	const outputClosed = new Promise((resolve, reject) => {
		output.on("close", resolve);
		output.on("error", reject);
	});

	await archive.finalize();
	await outputClosed;

	console.log("\n================================");
	console.log(`Created: ${outputZip}`);
	console.log(`Added: ${result.added}`);
	console.log(`Missing: ${result.missing}`);
	console.log(`Failed: ${result.failed}`);
	console.log(`ZIP size: ${archive.pointer()} bytes`);
	console.log("================================");

	if (result.errors.length) {

		console.error("\nEncoding errors:");

		for (const error of result.errors) {
			console.error(`\n${error.filename}`);
			console.error(error.message);
		}

		throw new Error(
			`${result.failed} track(s) failed during encoding.`
		);
	}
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
