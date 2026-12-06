-- Place this Script in ServerScriptService.
-- This script only runs commands implemented in the local COMMAND_HANDLERS table.

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local API_BASE = "https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev"
local SERVER_SECRET_NAME = "REMOTE_ADMIN_SERVER_TOKEN"
local POLL_INTERVAL = 5

local secretOk, serverToken = pcall(function()
	return HttpService:GetSecret(SERVER_SECRET_NAME)
end)
if not secretOk then
	warn("[RemoteAdmin] Could not read the Roblox secret. Check the Secrets Store entry and domain allowlist.")
	return
end

local announcementEvent = ReplicatedStorage:FindFirstChild("RemoteAdminAnnouncement")
if not announcementEvent then
	announcementEvent = Instance.new("RemoteEvent")
	announcementEvent.Name = "RemoteAdminAnnouncement"
	announcementEvent.Parent = ReplicatedStorage
end

local function getPlayersSnapshot()
	local snapshot = {}
	for _, player in ipairs(Players:GetPlayers()) do
		table.insert(snapshot, {
			userId = player.UserId,
			username = player.Name,
			displayName = player.DisplayName,
		})
	end
	return snapshot
end

local function sendRequest(path, body)
	local requestOk, response = pcall(function()
		return HttpService:RequestAsync({
			Url = API_BASE .. path,
			Method = "POST",
			Headers = {
				["Content-Type"] = "application/json",
				["X-Server-Token"] = serverToken,
			},
			Body = HttpService:JSONEncode(body),
		})
	end)

	if not requestOk then
		warn("[RemoteAdmin] Could not contact Cloudflare:", response)
		return nil
	end

	if not response.Success then
		warn("[RemoteAdmin] HTTP request failed:", response.StatusCode, response.StatusMessage)
		return nil
	end

	local decodedOk, decoded = pcall(function()
		return HttpService:JSONDecode(response.Body)
	end)
	if not decodedOk then
		warn("[RemoteAdmin] Cloudflare returned invalid JSON.")
		return nil
	end

	return decoded
end

local function findPlayerByUserId(userId)
	for _, player in ipairs(Players:GetPlayers()) do
		if player.UserId == userId then
			return player
		end
	end
	return nil
end

local function findPlayerByUsername(username)
	local wanted = string.lower(username)
	for _, player in ipairs(Players:GetPlayers()) do
		if string.lower(player.Name) == wanted then
			return player
		end
	end
	return nil
end

local function getLivingCharacter(player)
	if not player then
		return nil, nil
	end
	local character = player.Character
	if not character then
		return nil, nil
	end
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	local root = character:FindFirstChild("HumanoidRootPart")
	if not humanoid or not root then
		return nil, nil
	end
	return character, humanoid
end

local COMMAND_HANDLERS = {}

COMMAND_HANDLERS.announce = function(command)
	local message = command.args and command.args.message
	if typeof(message) ~= "string" or #message < 1 or #message > 140 then
		error("Invalid announcement message.")
	end
	announcementEvent:FireAllClients(message, command.requestedBy or "Admin")
	return "Announcement sent to this server."
end

COMMAND_HANDLERS.heal = function(command)
	local target = findPlayerByUserId(command.targetUserId)
	if not target then
		error("The selected player left the server.")
	end

	local _, humanoid = getLivingCharacter(target)
	if not humanoid then
		error("The selected player has no active character.")
	end

	humanoid.Health = humanoid.MaxHealth
	return "Healed " .. target.Name .. "."
end

COMMAND_HANDLERS.bring = function(command)
	local target = findPlayerByUserId(command.targetUserId)
	if not target then
		error("The selected player left the server.")
	end

	local username = command.args and command.args.username
	if typeof(username) ~= "string" then
		error("Invalid username argument.")
	end

	local mover = findPlayerByUsername(username)
	if not mover then
		error("Player " .. username .. " is not in this server.")
	end
	if mover == target then
		error("The selected player cannot bring themselves.")
	end

	local targetCharacter = target.Character
	local moverCharacter = mover.Character
	local targetRoot = targetCharacter and targetCharacter:FindFirstChild("HumanoidRootPart")
	local moverRoot = moverCharacter and moverCharacter:FindFirstChild("HumanoidRootPart")
	if not targetRoot or not moverRoot then
		error("One of the players has no active character.")
	end

	moverCharacter:PivotTo(targetRoot.CFrame * CFrame.new(3, 0, 0))
	return "Brought " .. mover.Name .. " to " .. target.Name .. "."
end

local function executeCommand(command)
	local handler = COMMAND_HANDLERS[command.command]
	if not handler then
		error("This command is not enabled on the Roblox server.")
	end
	return handler(command)
end

local function report(commandId, success, message)
	local result = sendRequest("/api/server/result", {
		jobId = game.JobId,
		commandId = commandId,
		success = success,
		message = tostring(message):sub(1, 240),
	})
	if not result then
		warn("[RemoteAdmin] Could not report command result:", commandId)
	end
end

local function buildPollBody()
	return {
		jobId = game.JobId,
		placeId = game.PlaceId,
		players = getPlayersSnapshot(),
	}
end

if game.JobId == "" then
	warn("[RemoteAdmin] game.JobId is empty. This script needs to run in a live server or supported collaborative test server.")
end

while true do
	if game.JobId ~= "" then
		local pollResult = sendRequest("/api/server/poll", buildPollBody())
		if pollResult and type(pollResult.commands) == "table" then
			for _, command in ipairs(pollResult.commands) do
				local ok, message = pcall(executeCommand, command)
				report(command.id, ok, message)
				if ok then
					print("[RemoteAdmin]", message)
				else
					warn("[RemoteAdmin] Command failed:", message)
				end
			end
		end
	end
	task.wait(POLL_INTERVAL)
end
