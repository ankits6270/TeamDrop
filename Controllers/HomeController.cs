using Microsoft.AspNetCore.Mvc;

namespace TeamDrop.Controllers;

public class HomeController(IConfiguration configuration) : Controller
{
    public IActionResult Index() => View(Math.Clamp(configuration.GetValue("Transfer:BlobMemoryLimitMiB", 64), 1, 512));
}
