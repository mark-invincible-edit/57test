-- Place this LocalScript in StarterPlayer > StarterPlayerScripts.
-- Displays announcement messages sent by the server-side RemoteAdmin script.

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local player = Players.LocalPlayer
local announcementEvent = ReplicatedStorage:WaitForChild("RemoteAdminAnnouncement")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "RemoteAdminAnnouncements"
screenGui.ResetOnSpawn = false
screenGui.IgnoreGuiInset = true
screenGui.Parent = player:WaitForChild("PlayerGui")

local function showAnnouncement(message, sender)
	local banner = Instance.new("Frame")
	banner.Name = "Announcement"
	banner.AnchorPoint = Vector2.new(0.5, 0)
	banner.Position = UDim2.fromScale(0.5, -0.2)
	banner.Size = UDim2.new(0.8, 0, 0, 68)
	banner.BackgroundColor3 = Color3.fromRGB(17, 24, 39)
	banner.BackgroundTransparency = 0.08
	banner.BorderSizePixel = 0
	banner.Parent = screenGui

	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 10)
	corner.Parent = banner

	local stroke = Instance.new("UIStroke")
	stroke.Color = Color3.fromRGB(166, 243, 107)
	stroke.Transparency = 0.35
	stroke.Parent = banner

	local messageLabel = Instance.new("TextLabel")
	messageLabel.BackgroundTransparency = 1
	messageLabel.Position = UDim2.fromOffset(14, 7)
	messageLabel.Size = UDim2.new(1, -28, 0, 37)
	messageLabel.Font = Enum.Font.GothamSemibold
	messageLabel.TextColor3 = Color3.fromRGB(238, 244, 255)
	messageLabel.TextSize = 15
	messageLabel.TextWrapped = true
	messageLabel.Text = tostring(message)
	messageLabel.Parent = banner

	local byline = Instance.new("TextLabel")
	byline.BackgroundTransparency = 1
	byline.Position = UDim2.new(0, 14, 1, -18)
	byline.Size = UDim2.new(1, -28, 0, 12)
	byline.Font = Enum.Font.Gotham
	byline.TextColor3 = Color3.fromRGB(166, 243, 107)
	byline.TextSize = 9
	byline.TextXAlignment = Enum.TextXAlignment.Left
	byline.Text = "SERVER ANNOUNCEMENT · " .. tostring(sender or "Admin")
	byline.Parent = banner

	local enter = TweenService:Create(banner, TweenInfo.new(0.35, Enum.EasingStyle.Quint, Enum.EasingDirection.Out), {
		Position = UDim2.fromScale(0.5, 0.055),
	})
	enter:Play()

	task.delay(5, function()
		if not banner.Parent then
			return
		end
		local leave = TweenService:Create(banner, TweenInfo.new(0.3, Enum.EasingStyle.Quad, Enum.EasingDirection.In), {
			Position = UDim2.fromScale(0.5, -0.2),
			BackgroundTransparency = 1,
		})
		leave:Play()
		leave.Completed:Wait()
		banner:Destroy()
	end)
end

announcementEvent.OnClientEvent:Connect(showAnnouncement)
